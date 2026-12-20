/**
 * Client HTTP typé pour nos routes API (utilisé uniquement côté navigateur).
 * Centralise la lecture des erreurs normalisées `{ error: { code, message } }`.
 */
import type {
  ApiErrorBody,
  ConversationDetail,
  ConversationSummary,
  ModelInfo,
  ModelsResponse,
} from "./types";

const FALLBACK_ERROR = "Une erreur inattendue est survenue. Réessayez.";

/** Erreur côté client portant le statut HTTP et le code normalisé du serveur. */
export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

/** Vrai si l'erreur provient d'un AbortController (annulation volontaire). */
export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

/** Extrait le message lisible d'une réponse d'erreur de notre API. */
export async function readApiErrorMessage(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as Partial<ApiErrorBody>;
    const message = data?.error?.message;
    if (typeof message === "string" && message.trim()) return message;
  } catch {
    // Réponse non JSON (ex. erreur proxy) : message générique.
  }
  return FALLBACK_ERROR;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, cache: "no-store" });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiClientError(
      0,
      "Impossible de joindre le serveur. Vérifiez votre connexion puis réessayez.",
    );
  }

  if (!response.ok) {
    let message = FALLBACK_ERROR;
    let code: string | undefined;
    try {
      const data = (await response.json()) as Partial<ApiErrorBody>;
      if (typeof data?.error?.message === "string" && data.error.message.trim()) {
        message = data.error.message;
      }
      code = data?.error?.code;
    } catch {
      // Corps non JSON : on garde le message générique.
    }
    throw new ApiClientError(response.status, message, code);
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** Routes /api/conversations — l'historique est la propriété du serveur. */
export const conversationsApi = {
  /** Liste (éventuellement filtrée par `query`) les conversations. */
  async list(query: string, signal?: AbortSignal): Promise<ConversationSummary[]> {
    const trimmed = query.trim();
    const search = trimmed ? `?q=${encodeURIComponent(trimmed)}` : "";
    const data = await requestJson<{ conversations: ConversationSummary[] }>(
      `/api/conversations${search}`,
      { signal },
    );
    return data.conversations;
  },

  /** Charge une conversation et ses messages. */
  get(id: string, signal?: AbortSignal): Promise<ConversationDetail> {
    return requestJson<ConversationDetail>(
      `/api/conversations/${encodeURIComponent(id)}`,
      { signal },
    );
  },

  /** Renomme une conversation et retourne sa version à jour. */
  async rename(id: string, title: string): Promise<ConversationSummary> {
    const data = await requestJson<{ conversation: ConversationSummary }>(
      `/api/conversations/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      },
    );
    return data.conversation;
  },

  /** Supprime définitivement une conversation et ses messages. */
  remove(id: string): Promise<void> {
    return requestJson<void>(`/api/conversations/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
};

/** Route /api/models — liste des modèles relayée depuis OmniRoute. */
export const modelsApi = {
  async list(signal?: AbortSignal): Promise<ModelInfo[]> {
    const data = await requestJson<ModelsResponse>("/api/models", { signal });
    return data.models;
  },
};
