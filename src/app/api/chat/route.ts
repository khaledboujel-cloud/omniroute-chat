/**
 * POST /api/chat — proxy SSE sécurisé vers OmniRoute.
 *
 * Le navigateur n'envoie que le modèle et l'historique des messages ; la clé
 * API OmniRoute est ajoutée ici, côté serveur, et n'est jamais renvoyée.
 * La réponse est un flux `text/event-stream` relayé au fil de l'eau.
 */
import {
  getOmniRouteConfig,
  mapUpstreamError,
  ProxyError,
  requestChatCompletion,
  type UpstreamChatRequest,
} from "@/lib/omniroute";
import {
  DEFAULT_MODEL,
  type ApiChatMessage,
  type ChatRole,
} from "@/lib/types";

// Note : le runtime Node.js est le défaut des route handlers ; l'export
// `runtime` est interdit ici car `cacheComponents` est activé dans next.config.ts.

/** Limites de validation (protection simple contre les abus volumineux). */
const MAX_MESSAGES = 100;
const MAX_CONTENT_CHARS = 100_000;
const MAX_TOTAL_CHARS = 400_000;
const MODEL_PATTERN = /^[A-Za-z0-9._:/@-]{1,120}$/;
const ALLOWED_ROLES: readonly ChatRole[] = ["system", "user", "assistant"];

/** En-têtes d'une réponse SSE : pas de mise en cache ni de mise en tampon proxy. */
const SSE_HEADERS: HeadersInit = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

/**
 * Refuse les appels navigateur provenant d'une autre origine (protection
 * simple contre l'utilisation de notre proxy depuis un site tiers).
 * Les clients sans en-tête Origin (curl, tests serveur) restent autorisés.
 */
function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host");
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Valide et normalise le corps de la requête ; lève une ProxyError 400 sinon. */
function parseChatRequest(body: unknown): UpstreamChatRequest {
  const invalid = (message: string): never => {
    throw new ProxyError(400, "INVALID_REQUEST", message);
  };

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return invalid("Le corps de la requête doit être un objet JSON.");
  }
  const raw = body as Record<string, unknown>;

  // --- Modèle -------------------------------------------------------------
  let model = DEFAULT_MODEL;
  if (raw.model !== undefined && raw.model !== null) {
    if (typeof raw.model !== "string" || !MODEL_PATTERN.test(raw.model.trim())) {
      return invalid("Le champ « model » est invalide.");
    }
    model = raw.model.trim();
  }

  // --- Messages -----------------------------------------------------------
  if (!Array.isArray(raw.messages) || raw.messages.length === 0) {
    return invalid("Le champ « messages » doit être un tableau non vide.");
  }
  if (raw.messages.length > MAX_MESSAGES) {
    return invalid(`Trop de messages (maximum ${MAX_MESSAGES}).`);
  }

  let totalChars = 0;
  const messages: ApiChatMessage[] = raw.messages.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return invalid(`Message ${index + 1} invalide.`);
    }
    const { role, content } = item as Record<string, unknown>;
    if (typeof role !== "string" || !ALLOWED_ROLES.includes(role as ChatRole)) {
      return invalid(
        `Rôle invalide pour le message ${index + 1} (attendu : system, user ou assistant).`,
      );
    }
    if (typeof content !== "string" || content.trim().length === 0) {
      return invalid(`Le contenu du message ${index + 1} doit être une chaîne non vide.`);
    }
    if (content.length > MAX_CONTENT_CHARS) {
      return invalid(`Le message ${index + 1} dépasse la taille maximale autorisée.`);
    }
    totalChars += content.length;
    return { role: role as ChatRole, content };
  });
  if (totalChars > MAX_TOTAL_CHARS) {
    return invalid("La conversation est trop longue (taille totale dépassée).");
  }

  // --- Paramètres d'inférence optionnels ----------------------------------
  const payload: UpstreamChatRequest = { model, messages };

  if (raw.temperature !== undefined && raw.temperature !== null) {
    const t = raw.temperature;
    if (typeof t !== "number" || !Number.isFinite(t) || t < 0 || t > 2) {
      return invalid("Le champ « temperature » doit être un nombre entre 0 et 2.");
    }
    payload.temperature = t;
  }

  if (raw.max_tokens !== undefined && raw.max_tokens !== null) {
    const m = raw.max_tokens;
    if (typeof m !== "number" || !Number.isInteger(m) || m < 1 || m > 200_000) {
      return invalid("Le champ « max_tokens » doit être un entier positif.");
    }
    payload.max_tokens = m;
  }

  return payload;
}

/**
 * Relaie le flux SSE amont tel quel. Si le client se déconnecte (ou si le
 * flux amont est coupé), la lecture est annulée : `request.signal` branché sur
 * le fetch amont interrompt aussi la génération chez OmniRoute.
 */
function relaySseStream(upstreamBody: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = upstreamBody.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch {
        // Flux amont interrompu (annulation client ou coupure OmniRoute) :
        // on ferme proprement le flux descendant.
        try {
          controller.close();
        } catch {
          // Flux déjà fermé.
        }
      }
    },
    cancel() {
      // Le client a annulé la lecture : on libère la connexion amont.
      void reader.cancel().catch(() => {});
    },
  });
}

/**
 * Certains fournisseurs peuvent ignorer `stream: true` et renvoyer une réponse
 * JSON complète. On la convertit alors en un unique événement SSE compatible,
 * pour que le client n'ait qu'un seul format à gérer.
 */
async function convertNonStreamingResponse(upstream: Response): Promise<Response> {
  const text = await upstream.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ProxyError(
      502,
      "UPSTREAM",
      "OmniRoute a renvoyé une réponse dans un format inattendu.",
    );
  }

  const record = (data ?? {}) as {
    choices?: { message?: { content?: unknown } }[];
    error?: unknown;
  };

  if (record.error) {
    // Erreur glissée dans une réponse 200 : on la traduit comme une erreur amont.
    throw mapUpstreamError(502, text);
  }

  const rawContent = record.choices?.[0]?.message?.content;
  const content =
    typeof rawContent === "string"
      ? rawContent
      : Array.isArray(rawContent)
        ? rawContent
            .map((part) =>
              part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
                ? (part as { text: string }).text
                : "",
            )
            .join("")
        : "";

  const chunk = {
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
  };
  const body = `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: SSE_HEADERS });
}

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) {
      throw new ProxyError(403, "FORBIDDEN_ORIGIN");
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      throw new ProxyError(
        400,
        "INVALID_REQUEST",
        "Le corps de la requête doit être un JSON valide.",
      );
    }

    const payload = parseChatRequest(rawBody);
    const config = getOmniRouteConfig();

    // L'appel amont est lié au signal du client : s'il clique sur « Arrêter »,
    // la requête vers OmniRoute est annulée immédiatement.
    const upstream = await requestChatCompletion(config, payload, request.signal);

    const contentType = upstream.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("text/event-stream")) {
      return await convertNonStreamingResponse(upstream);
    }

    return new Response(relaySseStream(upstream.body as ReadableStream<Uint8Array>), {
      status: 200,
      headers: SSE_HEADERS,
    });
  } catch (error) {
    if (error instanceof ProxyError) {
      return error.toResponse();
    }
    // Journal serveur minimal : jamais de clé ni de corps de requête.
    console.error(
      "[api/chat] Erreur inattendue :",
      error instanceof Error ? error.message : "erreur inconnue",
    );
    return new ProxyError(500, "UPSTREAM", "Erreur interne inattendue.").toResponse();
  }
}
