/**
 * Validateurs serveur partagés (côté serveur uniquement).
 */
import { ApiError } from "./api-error";
import { TITLE_MAX_LENGTH } from "./types";

const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const MODEL_ID_PATTERN = /^[A-Za-z0-9._:/@+-]{1,120}$/;

/** Vrai si la valeur ressemble à un identifiant de conversation acceptable. */
export function isConversationId(value: unknown): value is string {
  return typeof value === "string" && CONVERSATION_ID_PATTERN.test(value);
}

/** Vrai si la chaîne est un identifiant de modèle acceptable pour OmniRoute. */
export function isModelId(value: unknown): value is string {
  return typeof value === "string" && MODEL_ID_PATTERN.test(value);
}

/**
 * Normalise et valide un titre fourni par l'utilisateur (renommage).
 * Espaces multiples réduits, bords retirés, longueur bornée à TITLE_MAX_LENGTH.
 */
export function normalizeTitle(value: unknown): string {
  if (typeof value !== "string") {
    throw new ApiError(
      400,
      "INVALID_REQUEST",
      "Le champ « title » doit être une chaîne de caractères.",
    );
  }
  const title = value.replace(/\s+/g, " ").trim();
  if (!title) {
    throw new ApiError(400, "INVALID_REQUEST", "Le titre ne peut pas être vide.");
  }
  if (title.length > TITLE_MAX_LENGTH) {
    throw new ApiError(
      400,
      "INVALID_REQUEST",
      `Le titre ne doit pas dépasser ${TITLE_MAX_LENGTH} caractères.`,
    );
  }
  return title;
}
