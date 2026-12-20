/**
 * Accès serveur à OmniRoute.
 *
 * ⚠️ Ce module lit les variables d'environnement secrètes : il ne doit être
 * importé QUE depuis des route handlers / du code serveur, jamais depuis un
 * composant client ("use client").
 */
import { ApiError } from "./api-error";
import type { ApiChatMessage } from "./types";

/** URL par défaut d'OmniRoute en local (voir .env.example). */
const DEFAULT_BASE_URL = "http://localhost:20128/v1";

/** Délai maximal d'attente des en-têtes de réponse d'OmniRoute (connexion + routage). */
const CONNECT_TIMEOUT_MS = 30_000;

export interface OmniRouteConfig {
  /** URL de base normalisée, sans slash final, ex. http://localhost:20128/v1 */
  baseUrl: string;
  apiKey: string;
}

/**
 * Lit la configuration OmniRoute depuis process.env (jamais depuis le client).
 * Lève une ApiError CONFIG si la clé est absente.
 */
export function getOmniRouteConfig(): OmniRouteConfig {
  const baseUrl = (process.env.OMNIROUTE_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(
    /\/+$/,
    "",
  );
  const apiKey = process.env.OMNIROUTE_API_KEY?.trim();
  if (!apiKey) {
    throw new ApiError(500, "CONFIG");
  }
  return { baseUrl, apiKey };
}

/** Tronque et nettoie un détail technique avant de le renvoyer au client. */
export function sanitizeDetail(raw: string, maxLength = 300): string | undefined {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}…` : cleaned;
}

/** Extrait un message lisible du corps d'erreur renvoyé par OmniRoute. */
function extractUpstreamDetail(bodyText: string): string | undefined {
  const text = bodyText.trim();
  if (!text) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      const error = record.error;
      if (typeof error === "string") return sanitizeDetail(error);
      if (error && typeof error === "object") {
        const message = (error as Record<string, unknown>).message;
        if (typeof message === "string") return sanitizeDetail(message);
      }
      if (typeof record.message === "string") return sanitizeDetail(record.message);
      if (typeof record.detail === "string") return sanitizeDetail(record.detail);
    }
  } catch {
    // Corps non JSON : on renvoie le texte brut assaini.
  }
  return sanitizeDetail(text);
}

/** Traduit un statut d'erreur OmniRoute en ApiError claire pour l'utilisateur. */
export function mapUpstreamError(status: number, bodyText: string): ApiError {
  const detail = extractUpstreamDetail(bodyText);

  if (status === 401 || status === 403) {
    return new ApiError(
      401,
      "AUTH",
      "Clé API OmniRoute refusée. Vérifiez OMNIROUTE_API_KEY dans .env.local.",
      detail,
    );
  }
  if (status === 429) {
    return new ApiError(429, "RATE_LIMIT", undefined, detail);
  }
  if (status === 503) {
    return new ApiError(503, "NO_PROVIDER", undefined, detail);
  }
  if (status === 504) {
    return new ApiError(504, "TIMEOUT", undefined, detail);
  }
  return new ApiError(
    status >= 500 ? 502 : status,
    "UPSTREAM",
    `OmniRoute a renvoyé une erreur (${status}).`,
    detail,
  );
}

/** Décrit une erreur réseau Node (code système) sans divulguer la clé. */
function describeFetchError(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const cause = (error as Error & { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === "string") return sanitizeDetail(code);
  }
  return sanitizeDetail(error.name === "TypeError" ? "" : error.message);
}

/** Extrait le texte d'un contenu qui peut être une chaîne ou un tableau de parties. */
function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const text = (part as { text?: unknown }).text;
          if (typeof text === "string") return text;
        }
        return "";
      })
      .join("");
  }
  return "";
}

/** Extrait le texte d'une réponse non streamée `/chat/completions` (choices[0].message.content). */
export function extractCompletionText(payload: unknown): string {
  const record = (payload ?? {}) as {
    choices?: { message?: { content?: unknown } }[];
  };
  return contentToText(record.choices?.[0]?.message?.content);
}

/** Modèle tel que listé par OmniRoute (GET /models). */
export interface UpstreamModel {
  id: string;
  ownedBy?: string;
}

/** Délai maximal accordé à la liste des modèles. */
const MODELS_TIMEOUT_MS = 10_000;

/** Extrait une liste de modèles d'une réponse OpenAI / OmniRoute aux formats variables. */
export function extractModelList(payload: unknown): UpstreamModel[] {
  let items: unknown[] = [];
  if (Array.isArray(payload)) {
    items = payload;
  } else if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    if (Array.isArray(record.data)) items = record.data;
    else if (Array.isArray(record.models)) items = record.models;
  }

  const models: UpstreamModel[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    let id: string | null = null;
    let ownedBy: string | undefined;
    if (typeof item === "string") {
      id = item;
    } else if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      if (typeof record.id === "string") id = record.id;
      else if (typeof record.name === "string") id = record.name;
      if (typeof record.owned_by === "string") ownedBy = record.owned_by;
      else if (typeof record.ownedBy === "string") ownedBy = record.ownedBy;
    }
    const trimmed = id?.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    models.push(ownedBy ? { id: trimmed, ownedBy } : { id: trimmed });
  }
  return models;
}

/**
 * Récupère la liste des modèles disponibles auprès d'OmniRoute (GET /models).
 * Lève une ApiError normalisée en cas d'échec.
 */
export async function requestModelList(
  config: OmniRouteConfig,
  signal?: AbortSignal,
): Promise<UpstreamModel[]> {
  const timeoutController = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, MODELS_TIMEOUT_MS);

  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutController.signal])
    : timeoutController.signal;

  try {
    const response = await fetch(`${config.baseUrl}/models`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      signal: combinedSignal,
      cache: "no-store",
    });

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw mapUpstreamError(response.status, text.slice(0, 4000));
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ApiError(502, "UPSTREAM", "OmniRoute a renvoyé une liste de modèles illisible.");
    }
    return extractModelList(payload);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (timedOut) throw new ApiError(504, "TIMEOUT");
    if (signal?.aborted) {
      throw new ApiError(499, "UPSTREAM", "Requête annulée par le client.");
    }
    throw new ApiError(502, "UNREACHABLE", undefined, describeFetchError(error));
  } finally {
    clearTimeout(timer);
  }
}

export interface UpstreamChatRequest {
  model: string;
  messages: ApiChatMessage[];
  temperature?: number;
  max_tokens?: number;
}

/**
 * Envoie une requête /chat/completions en streaming à OmniRoute.
 * Retourne la réponse amont (statut 2xx, corps SSE) ou lève une ApiError.
 *
 * @param signal Signal d'annulation du client : annule aussi l'appel amont.
 */
export async function requestChatCompletion(
  config: OmniRouteConfig,
  payload: UpstreamChatRequest,
  signal: AbortSignal,
): Promise<Response> {
  // Contrôleur dédié au délai de connexion ; l'annulation client passe
  // directement par `signal` (AbortSignal.any combine les deux).
  const timeoutController = new AbortController();
  let timedOut = false;

  // Délai d'attente des en-têtes uniquement : une fois le flux ouvert, une
  // génération longue peut durer sans limite (le timer est annulé plus bas).
  const timer = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, CONNECT_TIMEOUT_MS);

  let upstream: Response;
  try {
    upstream = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({ ...payload, stream: true }),
      signal: AbortSignal.any([signal, timeoutController.signal]),
      cache: "no-store",
    });
  } catch (error) {
    clearTimeout(timer);
    if (timedOut) {
      throw new ApiError(504, "TIMEOUT");
    }
    if (signal.aborted) {
      // Le client a fermé la connexion : inutile de générer une réponse.
      throw new ApiError(499, "UPSTREAM", "Requête annulée par le client.");
    }
    throw new ApiError(502, "UNREACHABLE", undefined, describeFetchError(error));
  }

  // En-têtes reçus : on lève le délai de connexion. Le signal client reste,
  // lui, branché sur le fetch et interrompt donc aussi la lecture du flux.
  clearTimeout(timer);

  if (!upstream.ok) {
    // Le corps d'erreur OmniRoute est typiquement petit (JSON) : on le borne.
    const text = await upstream.text().catch(() => "");
    throw mapUpstreamError(upstream.status, text.slice(0, 4000));
  }

  if (!upstream.body) {
    throw new ApiError(502, "UPSTREAM", "OmniRoute a renvoyé une réponse vide.");
  }

  return upstream;
}
