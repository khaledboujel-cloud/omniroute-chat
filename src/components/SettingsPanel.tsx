"use client";

/**
 * SettingsPanel — panneau modal des réglages du chat (présentational).
 *
 * Aucun état métier : les valeurs viennent de Chat.tsx (hook useChatSettings),
 * les modifications remontent par `onChange`. Seul l'état d'interface local
 * (focus, piège à tabulation, fermeture par Échap / voile) reste ici.
 */
import { useEffect, useRef } from "react";
import {
  modelLabel,
  SYSTEM_PROMPT_PRESETS,
  type ChatSettings,
  type ThemePreference,
} from "@/lib/settings";
import {
  DEFAULT_MODEL,
  MAX_TEMPERATURE,
  MAX_TOKENS_LIMIT,
  MIN_TEMPERATURE,
  SYSTEM_PROMPT_MAX_CHARS,
  type ModelInfo,
} from "@/lib/types";
import { CloseIcon, SpinnerIcon } from "./icons";

interface SettingsPanelProps {
  settings: ChatSettings;
  onChange: (patch: Partial<ChatSettings>) => void;
  onReset: () => void;
  onClose: () => void;
  models: ModelInfo[];
  modelsLoading: boolean;
  modelsError: string | null;
  onRetryModels: () => void;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "textarea:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: "system", label: "Système" },
  { value: "light", label: "Clair" },
  { value: "dark", label: "Sombre" },
];

export function SettingsPanel({
  settings,
  onChange,
  onReset,
  onClose,
  models,
  modelsLoading,
  modelsError,
  onRetryModels,
}: SettingsPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  // Focus initial sur le panneau (lecture du titre) + piège à tabulation + Échap.
  useEffect(() => {
    panelRef.current?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((element) => element.offsetParent !== null);
      if (focusables.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // Liste des modèles : « auto » toujours en tête, le modèle courant toujours présent.
  const modelIds: string[] = [];
  const addModel = (id: string) => {
    if (id && !modelIds.includes(id)) modelIds.push(id);
  };
  addModel(DEFAULT_MODEL);
  addModel(settings.model);
  for (const model of models) addModel(model.id);

  const activePreset = SYSTEM_PROMPT_PRESETS.find(
    (preset) => preset.prompt === settings.systemPrompt,
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-black/45"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        className="relative z-10 flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-2xl focus:outline-none"
      >
        {/* En-tête */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-3.5">
          <div>
            <h2 id="settings-title" className="text-base font-semibold tracking-tight">
              Réglages du chat
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              Enregistrés dans ce navigateur et appliqués aux prochains messages.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer les réglages"
            title="Fermer (Échap)"
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface hover:text-foreground"
          >
            <CloseIcon className="size-4.5" />
          </button>
        </div>

        {/* Contenu défilable */}
        <div className="scroll-slim min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-4">
          {/* Modèle */}
          <section className="space-y-2">
            <label htmlFor="settings-model" className="block text-sm font-medium">
              Modèle
            </label>
            <select
              id="settings-model"
              value={settings.model}
              onChange={(event) => onChange({ model: event.target.value })}
              disabled={modelsLoading}
              aria-describedby="settings-model-hint"
              className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-accent/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
            >
              {modelIds.map((id) => {
                const label = modelLabel(id);
                return (
                  <option key={id} value={id}>
                    {label === id ? id : `${label} — ${id}`}
                  </option>
                );
              })}
            </select>
            <div id="settings-model-hint" className="text-xs leading-relaxed text-muted">
              <p>
                « auto » laisse OmniRoute choisir le meilleur fournisseur gratuit disponible et
                basculer automatiquement en cas de quota épuisé. Les variantes « auto/* »
                privilégient la vitesse ou le coût.
              </p>
              {modelsLoading && (
                <p className="mt-1.5 inline-flex items-center gap-1.5" role="status">
                  <SpinnerIcon className="size-3.5 animate-spin" />
                  Chargement des modèles disponibles…
                </p>
              )}
              {modelsError && !modelsLoading && (
                <p role="alert" className="mt-1.5 flex flex-wrap items-center gap-2 text-danger">
                  <span>{modelsError}</span>
                  <button
                    type="button"
                    onClick={onRetryModels}
                    className="rounded-md border border-border bg-surface px-2 py-0.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-strong"
                  >
                    Réessayer
                  </button>
                </p>
              )}
            </div>
          </section>

          {/* Prompt système */}
          <section className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor="settings-system-prompt" className="text-sm font-medium">
                Prompt système
              </label>
              <span className="font-mono text-[11px] text-muted">
                {settings.systemPrompt.length}/{SYSTEM_PROMPT_MAX_CHARS}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-muted">
              Donne des instructions au modèle pour toute la conversation (ton, langue, format).
              Vide par défaut.
            </p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Presets de prompt système">
              {SYSTEM_PROMPT_PRESETS.map((preset) => {
                const isActive = activePreset?.id === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onChange({ systemPrompt: preset.prompt })}
                    aria-pressed={isActive}
                    title={preset.prompt}
                    className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                      isActive
                        ? "border-accent bg-accent-soft text-accent"
                        : "border-border bg-surface text-foreground hover:bg-surface-strong"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
              {settings.systemPrompt.length > 0 && (
                <button
                  type="button"
                  onClick={() => onChange({ systemPrompt: "" })}
                  className="rounded-full border border-border bg-surface px-2.5 py-1 text-xs font-medium text-muted transition-colors hover:bg-surface-strong hover:text-foreground"
                >
                  Effacer
                </button>
              )}
            </div>
            <textarea
              id="settings-system-prompt"
              value={settings.systemPrompt}
              onChange={(event) => onChange({ systemPrompt: event.target.value })}
              maxLength={SYSTEM_PROMPT_MAX_CHARS}
              rows={4}
              placeholder="Ex. : Réponds toujours en français, avec des exemples courts."
              className="scroll-slim block w-full resize-y rounded-xl border border-border bg-surface px-3 py-2 text-sm leading-relaxed text-foreground placeholder:text-muted focus:border-accent/60 focus:outline-none"
            />
          </section>

          {/* Température */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="settings-temperature" className="text-sm font-medium">
                Température
              </label>
              <output
                htmlFor="settings-temperature"
                className="rounded-md bg-surface px-2 py-0.5 font-mono text-xs text-foreground"
              >
                {settings.temperature.toFixed(1).replace(".", ",")}
              </output>
            </div>
            <p className="text-xs leading-relaxed text-muted">
              Plus basse = réponses plus précises et déterministes ; plus haute = plus variées et
              créatives (0 à 2).
            </p>
            <input
              id="settings-temperature"
              type="range"
              min={MIN_TEMPERATURE}
              max={MAX_TEMPERATURE}
              step={0.1}
              value={settings.temperature}
              onChange={(event) => onChange({ temperature: Number(event.target.value) })}
              className="w-full accent-accent"
            />
            <div className="flex justify-between text-[11px] text-muted" aria-hidden="true">
              <span>Précise</span>
              <span>Créative</span>
            </div>
          </section>

          {/* Max tokens */}
          <section className="space-y-2">
            <label htmlFor="settings-max-tokens" className="block text-sm font-medium">
              Longueur maximale de la réponse (tokens)
            </label>
            <input
              id="settings-max-tokens"
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_TOKENS_LIMIT}
              step={1}
              value={settings.maxTokens ?? ""}
              placeholder="Automatique"
              onChange={(event) => {
                const raw = event.target.value.trim();
                if (!raw) {
                  onChange({ maxTokens: null });
                  return;
                }
                const parsed = Number(raw);
                if (Number.isFinite(parsed)) onChange({ maxTokens: Math.trunc(parsed) });
              }}
              aria-describedby="settings-max-tokens-hint"
              className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-accent/60 focus:outline-none"
            />
            <p id="settings-max-tokens-hint" className="text-xs leading-relaxed text-muted">
              Vide = valeur par défaut du fournisseur. Valeur autorisée : 1 à {MAX_TOKENS_LIMIT}.
            </p>
          </section>

          {/* Thème */}
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Thème</legend>
            <div className="flex flex-wrap gap-4 rounded-xl border border-border bg-surface px-3 py-2.5">
              {THEME_OPTIONS.map((option) => (
                <label
                  key={option.value}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-sm text-foreground"
                >
                  <input
                    type="radio"
                    name="settings-theme"
                    value={option.value}
                    checked={settings.theme === option.value}
                    onChange={() => onChange({ theme: option.value })}
                    className="accent-accent"
                  />
                  {option.label}
                </label>
              ))}
            </div>
            <p className="text-xs leading-relaxed text-muted">
              « Système » suit la préférence clair/sombre de votre appareil.
            </p>
          </fieldset>
        </div>

        {/* Pied */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-5 py-3">
          <button
            type="button"
            onClick={onReset}
            className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-strong"
          >
            Réinitialiser
          </button>
          <div className="flex items-center gap-3">
            <span className="hidden text-[11px] text-muted sm:inline">
              <kbd className="font-sans font-medium">Ctrl+,</kbd> pour ouvrir
            </span>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-accent px-3.5 py-1.5 text-sm font-medium text-accent-foreground transition-colors hover:bg-accent-hover"
            >
              Terminé
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
