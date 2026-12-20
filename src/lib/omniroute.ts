/**
 * Accès serveur à OmniRoute.
 *
 * ⚠️ Ce module lit les variables d'environnement secrètes : il ne doit être
 * importé QUE depuis des route handlers / du code serveur, jamais depuis un
 * composant client ("use client").
 */
import {
  apiErrorBody,
  type ApiErrorBody,
  type ApiErrorCode,
  type ApiChatMessage,
} from "./types";

/** URL par défaut d'OmniRoute en local (voir .env.example). */
const DEFAULT_BASE_URL = "http://localhost:20128/v1";

/** Délai maximal d'attente des en-têtes de réponse d'OmniRoute (connexion + routage). */
const CONNECT_TIMEOUT_MS = 30_000;

const DEFAULT_ERROR_MESSAGES: Record<ApiErrorCode, string> = {
  CONFIG: "Le serveur n'est pas configuré : renseignez OMNIROUTE_BASE_URL et OMNIROUTE_API_KEY dans .env.local.",
  FORBIDDEN_ORIGIN: "Requête refusée : origine non autorisée.",
  INVALID_REQUEST: "Requête invalide.",
  AUTH: "Clé API OmniRoute refusée. Vérifiez OMNIROUTE_API_KEY dans .env.local.",
  RATE_LIMIT:
    "Quota épuisé chez les fournisseurs (429). Réessayez dans quelques instants ou changez de modèle.",
  NO_PROVIDER:
    "Aucun fournisseur éligible n'est disponible pour le moment (503). Vérifiez vos fournisseurs connectés dans OmniRoute.",
  UNREACHABLE:
    "Impossible de joindre OmniRoute. Vérifiez qu'il est démarré et que OMNIROUTE_BASE_URL est correcte.",
  TIMEOUT:
    "OmniRoute n'a pas répondu à temps. Le service est peut-être surchargé : réessayez.",
  UPSTREAM: "OmniRoute a renvoyé une erreur inattendue.",
};

/** Erreur applicative portant un statut HTTP et un code normalisé. */
export class ProxyError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ApiErrorCode,
    message?: string,
    public readonly detail?: string,
  ) {
    super(message ?? DEFAULT_ERROR_MESSAGES[code]);
    this.name = "ProxyError";
  }

  /** Convertit l'erreur en réponse JSON propre, sans jamais exposer de secret. */
  toResponse(): Response {
    const body: ApiErrorBody = apiErrorBody(this.code, this.message, this.detail);
    return Response.json(body, {
      status: this.status,
      headers: { "Cache-Control": "no-store" },
    });
  }
}

export interface OmniRouteConfig {
  /** URL de base normalisée, sans slash final, ex. http://localhost:20128/v1 */
  baseUrl: string;
  apiKey: string;
}

/**
 * Lit la configuration OmniRoute depuis process.env (jamais depuis le client).
 * Lève une ProxyError CONFIG si la clé est absente.
 */
export function getOmniRouteConfig(): OmniRouteConfig {
  const baseUrl = (process.env.OMNIROUTE_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(
    /\/+$/,
    "",
  );
  const apiKey = process.env.OMNIROUTE_API_KEY?.trim();
  if (!apiKey) {
    throw new ProxyError(500, "CONFIG");
  }
  return { baseUrl, apiKey };
}

/** Tronque et nettoie un détail technique avant de le renvoyer au client. */
function sanitizeDetail(raw: string, maxLength = 300): string | undefined {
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

/** Traduit un statut d'erreur OmniRoute en ProxyError claire pour l'utilisateur. */
export function mapUpstreamError(status: number, bodyText: string): ProxyError {
  const detail = extractUpstreamDetail(bodyText);

  if (status === 401 || status === 403) {
    return new ProxyError(
      401,
      "AUTH",
      "Clé API OmniRoute refusée. Vérifiez OMNIROUTE_API_KEY dans .env.local.",
      detail,
    );
  }
  if (status === 429) {
    return new ProxyError(429, "RATE_LIMIT", undefined, detail);
  }
  if (status === 503) {
    return new ProxyError(503, "NO_PROVIDER", undefined, detail);
  }
  if (status === 504) {
    return new ProxyError(504, "TIMEOUT", undefined, detail);
  }
  return new ProxyError(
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

export interface UpstreamChatRequest {
  model: string;
  messages: ApiChatMessage[];
  temperature?: number;
  max_tokens?: number;
}

/**
 * Envoie une requête /chat/completions en streaming à OmniRoute.
 * Retourne la réponse amont (statut 2xx, corps SSE) ou lève une ProxyError.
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
      throw new ProxyError(504, "TIMEOUT");
    }
    if (signal.aborted) {
      // Le client a fermé la connexion : inutile de générer une réponse.
      throw new ProxyError(499, "UPSTREAM", "Requête annulée par le client.");
    }
    throw new ProxyError(502, "UNREACHABLE", undefined, describeFetchError(error));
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
    throw new ProxyError(502, "UPSTREAM", "OmniRoute a renvoyé une réponse vide.");
  }

  return upstream;
}
