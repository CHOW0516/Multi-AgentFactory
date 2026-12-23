import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { apiFetch } from "../api/client";
import { useAuthStore } from "../shell/auth-store";
import { useThemeStore, type ThemeName } from "../theme/theme-store";
import { takeLanguageChosenAtLogin, useLocale, type ChatLanguage, type Language } from "./locale";

export interface Preferences { language: Language; chat_language: ChatLanguage; theme: ThemeName; popups: boolean; show_ping_mascot: boolean; all_alerts?: boolean; ping_guide?: boolean; tutorial_seen?: boolean }

export function preferenceKey(userId: string | undefined) {
  return ["preferences", userId];
}

export function usePreferences() {
  const userId = useAuthStore((state) => state.user?.id);
  return useQuery({
    queryKey: preferenceKey(userId),
    queryFn: ({ signal }) => apiFetch<Preferences>("/me/preferences", { signal }),
    enabled: Boolean(userId),
  });
}

export function useFactoryPreferences() {
  const userId = useAuthStore((state) => state.user?.id);
  return useQuery({
    queryKey: ["settings"], enabled: Boolean(userId),
    queryFn: ({ signal }) => apiFetch<{ timezone: string; chat_actions_enabled?: boolean }>("/settings", { signal }),
  });
}

export function useAccountPreferences() {
  const cache = useQueryClient();
  const userId = useAuthStore((state) => state.user?.id);
  const { data } = usePreferences();
  const { data: settings } = useFactoryPreferences();
  useEffect(() => {
    if (settings?.timezone) useLocale.getState().setTimezone(settings.timezone);
  }, [settings?.timezone]);
  useEffect(() => {
    if (!data) return;
    useThemeStore.getState().setTheme(data.theme);
    const chosenLanguage = takeLanguageChosenAtLogin();
    useLocale.getState().select(chosenLanguage ?? data.language);
    if (chosenLanguage && chosenLanguage !== data.language) {
      apiFetch<Preferences>("/me/preferences", { method: "PATCH", body: { language: chosenLanguage } })
        .then((saved) => cache.setQueryData(preferenceKey(userId), saved))
        .catch(() => { /* the chosen language stays on screen until the next login */ });
    }
  }, [data, cache, userId]);
}
