/**
 * Réglages du chat — préférences locales au navigateur (aucune donnée sensible).
 *
 * Ils sont transmis à chaque POST /api/chat et validés de nouveau côté serveur.
 * Le thème est résolu en `data-theme="light" | "dark"` sur <html> ; le script
 * inline de layout.tsx applique la préférence avant le premier rendu.
 */
import {
  DEFAULT_MODEL,
  DEFAULT_TEMPERATURE,
  MAX_TEMPERATURE,
  MAX_TOKENS_LIMIT,
  MIN_TEMPERATURE,
  SYSTEM_PROMPT_MAX_CHARS,
} from "./types";

export const SETTINGS_STORAGE_KEY = "omniroute-chat:settings";

export type ThemePreference = "system" | "light" | "dark";

export interface ChatSettings {
  model: string;
  systemPrompt: string;
  temperature: number;
  /** null = valeur par défaut du fournisseur (champ non envoyé). */
  maxTokens: number | null;
  theme: ThemePreference;
}

export const DEFAULT_SETTINGS: ChatSettings = {
  model: DEFAULT_MODEL,
  systemPrompt: "",
  temperature: DEFAULT_TEMPERATURE,
  maxTokens: null,
  theme: "system",
};

export interface SystemPromptPreset {
  id: string;
  label: string;
  prompt: string;
}

/** Presets de prompt système : courts, utiles, faciles à modifier ensuite. */
export const SYSTEM_PROMPT_PRESETS: SystemPromptPreset[] = [
  {
    id: "concise",
    label: "Réponse directe",
    prompt:
      "Réponds de façon claire, directe et concise. Va à l'essentiel sans préambule inutile.",
  },
  {
    id: "teacher",
    label: "Explications pédagogiques",
    prompt:
      "Explique pas à pas, avec des mots simples et des exemples concrets. Vérifie que chaque étape est claire pour un débutant.",
  },
  {
    id: "developer",
    label: "Développeur senior",
    prompt:
      "Réponds comme un développeur senior : code complet et idiomatique, explications courtes, bonnes pratiques et pièges éventuels.",
  },
  {
    id: "writer",
    label: "Rédacteur",
    prompt:
      "Rédige un texte fluide, structuré et soigné en français, avec des titres et des phrases claires.",
  },
  {
    id: "translator",
    label: "Traducteur",
    prompt:
      "Traduis fidèlement le texte fourni en français naturel, sans ajouter de commentaires.",
  },
];

const MODEL_ID_PATTERN = /^[A-Za-z0-9._:/@+-]{1,120}$/;
const THEME_VALUES: ThemePreference[] = ["system", "light", "dark"];

function clampTemperature(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_TEMPERATURE;
  const clamped = Math.min(MAX_TEMPERATURE, Math.max(MIN_TEMPERATURE, value));
  return Math.round(clamped * 10) / 10;
}

function normalizeMaxTokens(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.trunc(value);
  if (rounded < 1) return null;
  return Math.min(MAX_TOKENS_LIMIT, rounded);
}

/** Normalise des réglages potentiellement corrompus ou partiels. */
export function sanitizeSettings(raw: unknown): ChatSettings {
  const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const model =
    typeof record.model === "string" && MODEL_ID_PATTERN.test(record.model.trim())
      ? record.model.trim()
      : DEFAULT_SETTINGS.model;
  const systemPrompt =
    typeof record.systemPrompt === "string"
      ? record.systemPrompt.slice(0, SYSTEM_PROMPT_MAX_CHARS)
      : DEFAULT_SETTINGS.systemPrompt;
  const temperature = clampTemperature(record.temperature);
  const maxTokens = normalizeMaxTokens(record.maxTokens);
  const theme = THEME_VALUES.includes(record.theme as ThemePreference)
    ? (record.theme as ThemePreference)
    : DEFAULT_SETTINGS.theme;
  return { model, systemPrompt, temperature, maxTokens, theme };
}

/* -------------------------------------------------------------------------- */
/* Petite source externe (localStorage) lue via useSyncExternalStore            */
/* -------------------------------------------------------------------------- */

const settingsListeners = new Set<() => void>();

/** S'abonne aux changements de réglages (onglet courant et autres onglets). */
export function subscribeSettings(onChange: () => void): () => void {
  settingsListeners.add(onChange);
  const onStorage = (event: StorageEvent) => {
    if (event.key === SETTINGS_STORAGE_KEY || event.key === null) onChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    settingsListeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/** Instantané brut (chaîne) : stable tant que localStorage ne change pas. */
export function getSettingsSnapshot(): string {
  try {
    return window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Côté serveur / hydratation : réglages par défaut. */
export function getSettingsServerSnapshot(): string {
  return "";
}

/** Convertit l'instantané brut en réglages sûrs (valeurs par défaut si absent/corrompu). */
export function parseSettingsSnapshot(raw: string): ChatSettings {
  if (!raw) return DEFAULT_SETTINGS;
  try {
    return sanitizeSettings(JSON.parse(raw));
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: ChatSettings): void {
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Stockage indisponible : les réglages restent valables pour la session.
  }
  for (const listener of settingsListeners) listener();
}

/** Résout la préférence de thème en thème effectif. */
export function resolveTheme(preference: ThemePreference): "light" | "dark" {
  if (preference === "light" || preference === "dark") return preference;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Applique le thème effectif sur <html> (variables CSS et contrôles natifs). */
export function applyTheme(preference: ThemePreference): void {
  const theme = resolveTheme(preference);
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

/** Libellé lisible d'un identifiant de modèle pour le sélecteur. */
export function modelLabel(id: string): string {
  switch (id) {
    case "auto":
      return "Automatique (recommandé)";
    case "auto/fast":
      return "Automatique — rapide";
    case "auto/cheap":
      return "Automatique — économique";
    case "auto/balanced":
      return "Automatique — équilibré";
    default:
      return id;
  }
}
