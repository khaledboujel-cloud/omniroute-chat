/**
 * Types partagés entre les routes API serveur et le client.
 * Aucun secret ni accès à l'environnement ici : ce fichier est importable
 * sans risque depuis un composant client.
 */

export type ChatRole = "system" | "user" | "assistant";

/** Rôles réellement persistés dans l'historique. */
export type PersistedRole = "user" | "assistant";

/** Message au format attendu par l'API OpenAI / OmniRoute. */
export interface ApiChatMessage {
  role: ChatRole;
  content: string;
}

/** Modèle utilisé par défaut : OmniRoute choisit le meilleur fournisseur disponible. */
export const DEFAULT_MODEL = "auto";

/** Réglages d'inférence par défaut (validés aussi côté serveur). */
export const DEFAULT_TEMPERATURE = 0.7;
export const MIN_TEMPERATURE = 0;
export const MAX_TEMPERATURE = 2;
export const MAX_TOKENS_LIMIT = 32768;
export const SYSTEM_PROMPT_MAX_CHARS = 8000;

/** Longueur maximale d'un titre de conversation (renommage manuel et IA). */
export const TITLE_MAX_LENGTH = 80;

/** Modèle exposé par GET /api/models. */
export interface ModelInfo {
  id: string;
  ownedBy?: string;
}

/** Réponse de GET /api/models. */
export interface ModelsResponse {
  models: ModelInfo[];
  defaultModel: string;
}

/** Corps de la requête acceptée par POST /api/chat. */
export interface ChatRequestBody {
  /** null / absent : le serveur crée une nouvelle conversation. */
  conversationId?: string | null;
  /** Nouveau message de l'utilisateur (l'historique vient de la base). */
  content: string;
  model?: string;
  /** Prompt système optionnel, préfixé à l'historique pour cet appel. */
  systemPrompt?: string;
  /** Entre 0 et 2 ; absent = valeur par défaut du fournisseur. */
  temperature?: number;
  /** Entier entre 1 et 32768 ; absent = valeur par défaut du fournisseur. */
  maxTokens?: number;
}

/** Conversation telle que renvoyée par l'API (sans ses messages). */
export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

/** Message persisté tel que renvoyé par l'API. */
export interface ConversationMessage {
  id: number;
  role: PersistedRole;
  content: string;
  createdAt: number;
}

/** Conversation complète avec ses messages (GET /api/conversations/[id]). */
export interface ConversationDetail {
  conversation: ConversationSummary;
  messages: ConversationMessage[];
}

/** Codes d'erreur normalisés renvoyés par nos routes API. */
export type ApiErrorCode =
  | "CONFIG"
  | "FORBIDDEN_ORIGIN"
  | "INVALID_REQUEST"
  | "NOT_FOUND"
  | "AUTH"
  | "RATE_LIMIT"
  | "NO_PROVIDER"
  | "UNREACHABLE"
  | "TIMEOUT"
  | "UPSTREAM"
  | "INTERNAL";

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

/* -------------------------------------------------------------------------- */
/* Types propres à l'interface (client)                                       */
/* -------------------------------------------------------------------------- */

export type MessageStatus = "streaming" | "done" | "stopped" | "error";

/** Message affiché dans le chat (persisté, en cours de génération ou en erreur). */
export interface UiMessage {
  /** Identifiant local (les ids serveur ne servent qu'au rechargement). */
  id: string;
  role: PersistedRole;
  content: string;
  status: MessageStatus;
  /** Message d'erreur lisible (uniquement si status === "error"). */
  error?: string;
}
