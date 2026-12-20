/**
 * POST /api/chat — envoi d'un message et génération de la réponse en streaming.
 *
 * Le client n'envoie que `{ conversationId, content }` (et éventuellement
 * `model`). Le serveur est la seule source de vérité de l'historique :
 *   1. il crée la conversation si `conversationId` est absent (titre de repli
 *      dérivé du premier message) et enregistre le message utilisateur ;
 *   2. il lance en parallèle la génération IA du titre (jamais attendue avant
 *      le streaming, jamais bloquante pour l'affichage de la réponse) ;
 *   3. il relit tout l'historique en base et appelle OmniRoute en `stream: true` ;
 *   4. il relaie le flux SSE tout en accumulant le texte de la réponse, puis
 *      enregistre le message assistant à la fin (ou à l'arrêt), sauf s'il est vide.
 *
 * La clé API OmniRoute est ajoutée ici, côté serveur, et n'est jamais renvoyée.
 * La réponse porte l'en-tête `X-Conversation-Id` (y compris en cas d'erreur
 * après création) et un événement SSE `event: title` émis après `[DONE]`.
 */
import { randomUUID } from "node:crypto";
import { ApiError, errorResponse, readJsonBody } from "@/lib/api-error";
import {
  addMessage,
  createConversation,
  getConversation,
  getMessages,
} from "@/lib/db/conversations";
import { assertSameOrigin } from "@/lib/http";
import {
  extractCompletionText,
  getOmniRouteConfig,
  mapUpstreamError,
  requestChatCompletion,
  type UpstreamChatRequest,
} from "@/lib/omniroute";
import { parseStreamChunk, SseParser, type SseEvent } from "@/lib/sse";
import { deriveFallbackTitle, generateAndStoreTitle } from "@/lib/title";
import {
  DEFAULT_MODEL,
  MAX_TEMPERATURE,
  MAX_TOKENS_LIMIT,
  MIN_TEMPERATURE,
  SYSTEM_PROMPT_MAX_CHARS,
  type ApiChatMessage,
} from "@/lib/types";
import { isConversationId, isModelId } from "@/lib/validation";

// Note : le runtime Node.js est le défaut des route handlers ; l'export
// `runtime` est interdit ici car `cacheComponents` est activé dans next.config.ts.

const MAX_CONTENT_CHARS = 100_000;

/** En-têtes de base d'une réponse SSE (pas de cache ni de mise en tampon proxy). */
const SSE_BASE_HEADERS: Record<string, string> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

function sseHeaders(conversationId: string): Record<string, string> {
  return { ...SSE_BASE_HEADERS, "X-Conversation-Id": conversationId };
}

/* -------------------------------------------------------------------------- */
/* Validation du corps                                                        */
/* -------------------------------------------------------------------------- */

interface ChatInput {
  conversationId: string | null;
  content: string;
  model: string;
  systemPrompt: string;
  temperature?: number;
  maxTokens?: number;
}

/** Valide et normalise le corps ; lève une ApiError 400 sinon. */
function parseChatRequest(body: unknown): ChatInput {
  const invalid = (message: string): never => {
    throw new ApiError(400, "INVALID_REQUEST", message);
  };

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return invalid("Le corps de la requête doit être un objet JSON.");
  }
  const raw = body as Record<string, unknown>;

  // --- Conversation cible (absente = nouvelle conversation) ---------------
  let conversationId: string | null = null;
  if (raw.conversationId !== undefined && raw.conversationId !== null) {
    if (!isConversationId(raw.conversationId)) {
      return invalid("Le champ « conversationId » est invalide.");
    }
    conversationId = raw.conversationId;
  }

  // --- Message utilisateur -------------------------------------------------
  if (typeof raw.content !== "string" || raw.content.trim().length === 0) {
    return invalid("Le champ « content » doit être une chaîne non vide.");
  }
  const content = raw.content.trim();
  if (content.length > MAX_CONTENT_CHARS) {
    return invalid("Le message dépasse la taille maximale autorisée.");
  }

  // --- Modèle (« auto » par défaut) ----------------------------------------
  let model = DEFAULT_MODEL;
  if (raw.model !== undefined && raw.model !== null) {
    if (!isModelId(raw.model)) {
      return invalid("Le champ « model » est invalide.");
    }
    model = raw.model.trim();
  }

  // --- Prompt système optionnel --------------------------------------------
  let systemPrompt = "";
  if (raw.systemPrompt !== undefined && raw.systemPrompt !== null) {
    if (typeof raw.systemPrompt !== "string") {
      return invalid("Le champ « systemPrompt » doit être une chaîne de caractères.");
    }
    systemPrompt = raw.systemPrompt.trim();
    if (systemPrompt.length > SYSTEM_PROMPT_MAX_CHARS) {
      return invalid(
        `Le prompt système ne doit pas dépasser ${SYSTEM_PROMPT_MAX_CHARS} caractères.`,
      );
    }
  }

  // --- Température (0 à 2) -------------------------------------------------
  let temperature: number | undefined;
  if (raw.temperature !== undefined && raw.temperature !== null) {
    if (typeof raw.temperature !== "number" || !Number.isFinite(raw.temperature)) {
      return invalid("Le champ « temperature » doit être un nombre.");
    }
    if (raw.temperature < MIN_TEMPERATURE || raw.temperature > MAX_TEMPERATURE) {
      return invalid(
        `La température doit être comprise entre ${MIN_TEMPERATURE} et ${MAX_TEMPERATURE}.`,
      );
    }
    temperature = raw.temperature;
  }

  // --- Longueur maximale (entier 1..MAX_TOKENS_LIMIT) ----------------------
  let maxTokens: number | undefined;
  if (raw.maxTokens !== undefined && raw.maxTokens !== null) {
    if (typeof raw.maxTokens !== "number" || !Number.isInteger(raw.maxTokens)) {
      return invalid("Le champ « maxTokens » doit être un entier.");
    }
    if (raw.maxTokens < 1 || raw.maxTokens > MAX_TOKENS_LIMIT) {
      return invalid(
        `Le nombre maximal de tokens doit être compris entre 1 et ${MAX_TOKENS_LIMIT}.`,
      );
    }
    maxTokens = raw.maxTokens;
  }

  return { conversationId, content, model, systemPrompt, temperature, maxTokens };
}

/* -------------------------------------------------------------------------- */
/* Persistance de la réponse assistant                                        */
/* -------------------------------------------------------------------------- */

/** Enregistre le texte accumulé ; un message assistant vide n'est jamais persisté. */
function persistAssistantMessage(conversationId: string, rawText: string): void {
  const content = rawText.trim();
  if (!content) return;
  try {
    addMessage(conversationId, "assistant", content);
  } catch (error) {
    // Ex. conversation supprimée pendant la génération : on n'interrompt pas le flux.
    console.warn(
      `[api/chat] Réponse non enregistrée : ${error instanceof Error ? error.message : "erreur inconnue"}`,
    );
  }
}

/** Envoie l'événement SSE `title` si un titre a été obtenu (jamais bloquant). */
async function sendTitleEvent(
  titlePromise: Promise<string | null>,
  send: (payload: string) => void,
): Promise<void> {
  try {
    const title = await titlePromise;
    if (title) {
      send(`event: title\ndata: ${JSON.stringify({ title })}\n\n`);
    }
  } catch {
    // Le titre de repli est déjà en base : rien d'autre à faire.
  }
}

/* -------------------------------------------------------------------------- */
/* Relais SSE avec accumulation du texte                                      */
/* -------------------------------------------------------------------------- */

interface RelayOptions {
  upstreamBody: ReadableStream<Uint8Array>;
  conversationId: string;
  titlePromise: Promise<string | null>;
}

function closeQuietly(controller: ReadableStreamDefaultController<Uint8Array>): void {
  try {
    controller.close();
  } catch {
    // Flux déjà fermé ou annulé.
  }
}

/**
 * Relaie les octets SSE d'OmniRoute au client tout en accumulant les deltas
 * `choices[0].delta.content`. À la fin du flux (ou à l'annulation), le texte
 * accumulé est enregistré. Le titre IA est émis après la fin de la réponse.
 */
function relayAssistantStream({
  upstreamBody,
  conversationId,
  titlePromise,
}: RelayOptions): ReadableStream<Uint8Array> {
  const reader = upstreamBody.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const parser = new SseParser();

  let assistantText = "";
  let finalized = false;

  /** Accumule le texte des événements SSE standards (type `message`). */
  const accumulate = (events: SseEvent[]) => {
    for (const event of events) {
      if (event.event !== "message") continue;
      const { text } = parseStreamChunk(event.data);
      if (text) assistantText += text;
    }
  };

  /** Enregistre la réponse une seule fois (fin normale, erreur amont ou arrêt). */
  const finalize = () => {
    if (finalized) return;
    finalized = true;
    persistAssistantMessage(conversationId, assistantText);
  };

  const sendText = (controller: ReadableStreamDefaultController<Uint8Array>, payload: string) => {
    try {
      controller.enqueue(encoder.encode(payload));
    } catch {
      // Flux aval annulé pendant l'attente du titre.
    }
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch {
        // Flux amont interrompu (annulation client ou coupure OmniRoute).
        finalize();
        closeQuietly(controller);
        return;
      }

      if (!chunk.done) {
        accumulate(parser.push(decoder.decode(chunk.value, { stream: true })));
        try {
          controller.enqueue(chunk.value);
        } catch {
          // Flux aval annulé : le cancel() se charge de l'enregistrement.
        }
        return;
      }

      // Fin du flux amont : on traite les données résiduelles puis on enregistre.
      accumulate(parser.push(decoder.decode()));
      accumulate(parser.flush());
      finalize();

      // Titre IA : émis APRÈS `[DONE]`, donc sans retarder l'affichage de la réponse.
      await sendTitleEvent(titlePromise, (payload) => sendText(controller, payload));
      closeQuietly(controller);
    },
    cancel() {
      // Client parti (bouton « Arrêter la génération ») : le fetch amont est
      // annulé via le signal de la requête ; on conserve le texte déjà reçu.
      finalize();
      void reader.cancel().catch(() => {});
    },
  });
}

/**
 * Certains fournisseurs peuvent ignorer `stream: true` et renvoyer une réponse
 * JSON complète : on la convertit en un unique événement SSE compatible, puis
 * on émet le titre quand il est prêt.
 */
function createNonStreamingSseStream(
  conversationId: string,
  content: string,
  titlePromise: Promise<string | null>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  persistAssistantMessage(conversationId, content);

  const chunk = {
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const sendText = (payload: string) => {
        try {
          controller.enqueue(encoder.encode(payload));
        } catch {
          // Flux annulé.
        }
      };
      sendText(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
      await sendTitleEvent(titlePromise, sendText);
      closeQuietly(controller);
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Handler                                                                    */
/* -------------------------------------------------------------------------- */

export async function POST(request: Request) {
  // Renseigné dès que la conversation existe : sert à l'en-tête X-Conversation-Id
  // même si une erreur survient ensuite (OmniRoute injoignable, 429…).
  let conversationId: string | null = null;

  try {
    assertSameOrigin(request);
    const input = parseChatRequest(await readJsonBody(request));

    // Configuration vérifiée avant toute écriture en base.
    const config = getOmniRouteConfig();

    // 1. Conversation cible + message utilisateur (source de vérité).
    let fallbackTitle: string | null = null;
    if (input.conversationId === null) {
      conversationId = randomUUID();
      fallbackTitle = deriveFallbackTitle(input.content);
      createConversation({ id: conversationId, title: fallbackTitle });
    } else {
      const existing = getConversation(input.conversationId);
      if (!existing) {
        throw new ApiError(404, "NOT_FOUND", "Conversation introuvable.");
      }
      conversationId = existing.id;
    }
    const activeConversationId = conversationId;

    addMessage(activeConversationId, "user", input.content);

    // 2. Titre IA lancé en parallèle : jamais attendu avant le streaming.
    const titlePromise: Promise<string | null> = fallbackTitle
      ? generateAndStoreTitle(activeConversationId, input.content, fallbackTitle)
      : Promise.resolve(null);

    // 3. Appel amont avec l'historique complet relu depuis la base.
    //    Le prompt système éventuel est préfixé pour cet appel, sans être persisté
    //    dans l'historique de la conversation.
    const history: ApiChatMessage[] = getMessages(activeConversationId).map(
      ({ role, content }) => ({ role, content }),
    );
    const messages: ApiChatMessage[] = input.systemPrompt
      ? [{ role: "system", content: input.systemPrompt }, ...history]
      : history;
    const payload: UpstreamChatRequest = { model: input.model, messages };
    if (input.temperature !== undefined) payload.temperature = input.temperature;
    if (input.maxTokens !== undefined) payload.max_tokens = input.maxTokens;

    let upstream: Response;
    try {
      upstream = await requestChatCompletion(config, payload, request.signal);
    } catch (error) {
      // La génération du titre poursuit son chemin en arrière-plan.
      void titlePromise.catch(() => {});
      throw error;
    }

    const headers = sseHeaders(activeConversationId);
    const contentType = upstream.headers.get("content-type") ?? "";

    // 4a. Réponse amont non streamée : conversion en SSE.
    if (!contentType.toLowerCase().includes("text/event-stream")) {
      const text = await upstream.text();
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        void titlePromise.catch(() => {});
        throw new ApiError(
          502,
          "UPSTREAM",
          "OmniRoute a renvoyé une réponse dans un format inattendu.",
        );
      }
      if (data && typeof data === "object" && "error" in data && (data as { error?: unknown }).error) {
        void titlePromise.catch(() => {});
        throw mapUpstreamError(502, text);
      }
      const content = extractCompletionText(data);
      return new Response(
        createNonStreamingSseStream(activeConversationId, content, titlePromise),
        { status: 200, headers },
      );
    }

    // 4b. Flux SSE relayé, accumulé et persisté.
    return new Response(
      relayAssistantStream({
        upstreamBody: upstream.body as ReadableStream<Uint8Array>,
        conversationId: activeConversationId,
        titlePromise,
      }),
      { status: 200, headers },
    );
  } catch (error) {
    return errorResponse(
      error,
      "api/chat",
      conversationId ? { "X-Conversation-Id": conversationId } : undefined,
    );
  }
}
