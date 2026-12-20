/**
 * Titre des conversations.
 *
 * - `deriveFallbackTitle` : titre de repli immédiat, dérivé du premier message.
 *   Il est enregistré dès la création de la conversation, donc l'historique
 *   n'est jamais sans titre, même si l'IA échoue ou est lente.
 * - `requestAiTitle` : demande un titre court à OmniRoute (appel non streamé,
 *   côté serveur uniquement, avec timeout). Ne lève jamais : retourne null en cas
 *   d'échec (OmniRoute injoignable, quota, réponse inexploitable…).
 * - `generateAndStoreTitle` : orchestre l'appel IA puis remplace le titre de
 *   repli en base, uniquement si l'utilisateur ne l'a pas renommé entre-temps.
 */
import { compareAndSetTitle, getConversation } from "./db/conversations";
import {
  extractCompletionText,
  getOmniRouteConfig,
  sanitizeDetail,
} from "./omniroute";
import { TITLE_MAX_LENGTH } from "./types";

/** Délai maximal accordé à la génération IA du titre. */
const TITLE_TIMEOUT_MS = 8_000;

/** Seule la première partie d'un message très long est envoyée au modèle. */
const TITLE_INPUT_MAX_CHARS = 1_500;

/**
 * Modèle utilisé pour le titre : la variante `auto/fast` privilégie la latence,
 * le titre étant un petit appel auxiliaire.
 */
const TITLE_MODEL = "auto/fast";

const TITLE_SYSTEM_PROMPT = [
  "Tu génères le titre d'une conversation de chat à partir du premier message de l'utilisateur.",
  "Règles : 3 à 7 mots, dans la même langue que le message, 60 caractères maximum,",
  "sans guillemets, sans emoji, sans point final, sans préfixe « Titre : ».",
  "Réponds uniquement par le titre, sur une seule ligne.",
].join(" ");

/** Tronque proprement un texte à `maxLength` (coupe sur un espace si possible). */
function truncateAtWord(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength);
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace > maxLength * 0.5 ? cut.slice(0, lastSpace) : cut;
  return `${base.replace(/[\s,.;:!?…–—-]+$/u, "")}…`;
}

/**
 * Titre de repli déterministe dérivé du premier message (jamais vide).
 * Ex. « Explique-moi les bases de TypeScript avec un exemple concret. »
 */
export function deriveFallbackTitle(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "Nouvelle conversation";
  return truncateAtWord(normalized, 48);
}

/**
 * Nettoie le titre brut renvoyé par le modèle : retire guillemets, markdown,
 * préfixes courants, ponctuation finale et surplus d'espaces.
 * Retourne null si rien d'exploitable ne reste.
 */
export function sanitizeGeneratedTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;

  // On ne garde que la première ligne non vide.
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return null;

  let title = firstLine
    .replace(/^```[a-zA-Z]*\s*/, "")
    .replace(/```$/, "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^\*\*(.+)\*\*$/, "$1")
    .replace(/^(?:titre|title)\s*:\s*/i, "")
    .replace(/^["'«»“”‘’\s]+/, "")
    .replace(/["'«»“”‘’\s]+$/, "")
    .replace(/\s+/g, " ")
    .replace(/[.;:,]+$/u, "")
    .trim();

  if (!title) return null;

  if (title.length > TITLE_MAX_LENGTH) {
    title = truncateAtWord(title, TITLE_MAX_LENGTH);
  }
  return title.length > 0 ? title : null;
}

/**
 * Demande un titre à OmniRoute. Ne lève jamais : retourne null en cas d'échec.
 * N'utilise pas le signal du client : le titre ne doit pas dépendre de la
 * durée de vie de la requête de chat.
 */
export async function requestAiTitle(firstMessage: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TITLE_TIMEOUT_MS);

  try {
    const config = getOmniRouteConfig();
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: TITLE_MODEL,
        stream: false,
        temperature: 0.3,
        max_tokens: 32,
        messages: [
          { role: "system", content: TITLE_SYSTEM_PROMPT },
          { role: "user", content: firstMessage.slice(0, TITLE_INPUT_MAX_CHARS) },
        ],
      }),
      signal: controller.signal,
      cache: "no-store",
    });

    if (!response.ok) {
      console.warn(`[title] OmniRoute a répondu ${response.status} : repli sur le titre dérivé.`);
      return null;
    }

    const payload: unknown = await response.json();
    const title = sanitizeGeneratedTitle(extractCompletionText(payload));
    if (!title) {
      console.warn("[title] Réponse IA inexploitable : repli sur le titre dérivé.");
      return null;
    }
    return title;
  } catch (error) {
    const reason = controller.signal.aborted
      ? "délai dépassé"
      : sanitizeDetail(error instanceof Error ? error.message : "erreur inconnue");
    console.warn(`[title] Génération IA indisponible (${reason}) : repli sur le titre dérivé.`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Génère le titre IA puis l'enregistre, sans jamais rejeter.
 * Retourne le titre effectif à afficher (IA, titre actuel si renommé, ou repli).
 */
export async function generateAndStoreTitle(
  conversationId: string,
  firstMessage: string,
  fallbackTitle: string,
): Promise<string> {
  const generated = await requestAiTitle(firstMessage);

  if (!generated) {
    // On retourne le titre réellement en base (il a pu être renommé entre-temps).
    return getConversation(conversationId)?.title ?? fallbackTitle;
  }

  try {
    const applied = compareAndSetTitle(conversationId, fallbackTitle, generated);
    if (applied) return generated;
    // Titre déjà renommé par l'utilisateur ou conversation supprimée.
    return getConversation(conversationId)?.title ?? fallbackTitle;
  } catch (error) {
    console.warn(
      `[title] Impossible d'enregistrer le titre (${error instanceof Error ? error.message : "erreur inconnue"}).`,
    );
    return fallbackTitle;
  }
}
