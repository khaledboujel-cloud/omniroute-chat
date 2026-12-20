"use client";

/**
 * Hook des réglages du chat. localStorage est la source externe lue via
 * useSyncExternalStore : pas de décalage d'hydratation, pas de setState dans
 * un effet, et synchronisation entre onglets via l'événement `storage`.
 */
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
  applyTheme,
  DEFAULT_SETTINGS,
  getSettingsServerSnapshot,
  getSettingsSnapshot,
  parseSettingsSnapshot,
  saveSettings,
  sanitizeSettings,
  subscribeSettings,
  type ChatSettings,
  type ThemePreference,
} from "./settings";

export interface ChatSettingsController {
  settings: ChatSettings;
  updateSettings: (patch: Partial<ChatSettings>) => void;
  resetSettings: () => void;
}

export function useChatSettings(): ChatSettingsController {
  const raw = useSyncExternalStore(
    subscribeSettings,
    getSettingsSnapshot,
    getSettingsServerSnapshot,
  );
  const settings = useMemo(() => parseSettingsSnapshot(raw), [raw]);

  // Le script inline de layout.tsx a déjà appliqué le thème au premier rendu :
  // on ne réapplique ici que lorsqu'une nouvelle préférence arrive (changement
  // utilisateur, autre onglet, hydratation).
  const lastAppliedThemeRef = useRef<ThemePreference>(settings.theme);
  useEffect(() => {
    if (lastAppliedThemeRef.current === settings.theme) return;
    lastAppliedThemeRef.current = settings.theme;
    applyTheme(settings.theme);
  }, [settings.theme]);

  // Quand le thème suit le système, on réagit aux changements de l'OS.
  useEffect(() => {
    if (settings.theme !== "system") return;
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyTheme("system");
    mediaQuery.addEventListener("change", onChange);
    return () => mediaQuery.removeEventListener("change", onChange);
  }, [settings.theme]);

  const updateSettings = useCallback((patch: Partial<ChatSettings>) => {
    const current = parseSettingsSnapshot(getSettingsSnapshot());
    saveSettings(sanitizeSettings({ ...current, ...patch }));
  }, []);

  const resetSettings = useCallback(() => {
    saveSettings(DEFAULT_SETTINGS);
  }, []);

  return { settings, updateSettings, resetSettings };
}
