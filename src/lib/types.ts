/**
 * Types partagés entre les routes API serveur et le client.
 * Aucun secret ni accès à l'environnement ici : ce fichier est importable
 * sans risque depuis un composant client.
 */

export type ChatRole = "system" | "user" | "assistant";

/** Message au format attendu par l'API OpenAI / OmniRoute. */
export interface ApiChatMessage {
  role: ChatRole;
  content: string;
}

/** Modèle utilisé par défaut : OmniRoute choisit le meilleur fournisseur disponible. */
export const DEFAULT_MODEL = "auto";

/** Corps de la requête acceptée par POST /api/chat. */
export interface ChatRequestBody {
  model?: string;
  messages: ApiChatMessage[];
  temperature?: number;
  max_tokens?: number;
}

/** Codes d'erreur normalisés renvoyés par nos routes API. */
export type ApiErrorCode =
  | "CONFIG"
  | "FORBIDDEN_ORIGIN"
  | "INVALID_REQUEST"
  | "AUTH"
  | "RATE_LIMIT"
  | "NO_PROVIDER"
  | "UNREACHABLE"
  | "TIMEOUT"
  | "UPSTREAM";

/** Format uniforme des réponses d'erreur de nos routes API. */
export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    /** Détail technique court et assaini, jamais de secret. */
    detail?: string;
  };
}

/** Construit un corps d'erreur normalisé. */
export function apiErrorBody(
  code: ApiErrorCode,
  message: string,
  detail?: string,
): ApiErrorBody {
  return { error: detail ? { code, message, detail } : { code, message } };
}
