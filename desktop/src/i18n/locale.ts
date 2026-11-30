import { useCallback } from "react";
import { create } from "zustand";
import translations from "./messages.tsv?raw";

export const languages = {
  en: "English",
  "zh-Hans": "简体中文",
  ms: "Bahasa Melayu",
} as const;
export type Language = keyof typeof languages;
export type ChatLanguage = Language | "auto";
const locales: Record<Language, string> = { en: "en-GB", "zh-Hans": "zh-Hans-MY", ms: "ms-MY" };
const storageKey = "factory-language";
const messages = new Map(translations.trim().split("\n").map((line) => {
  const [key, chinese, malay] = line.trimEnd().split("\t");
  return [key, { "zh-Hans": chinese, ms: malay }] as const;
}));
type Values = Record<string, string | number>;

function savedLanguage(): Language {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === "zh-Hans" || saved === "ms") return saved;
  } catch { /* unavailable in this browser */ }
  return "en";
}

export const useLocale = create<{
  language: Language; timezone?: string; select(language: Language): void; setTimezone(timezone: string): void;
}>((set) => ({
  language: savedLanguage(),
  setTimezone(timezone) { set({ timezone }); },
  select(language) {
    document.documentElement.lang = language;
    try { localStorage.setItem(storageKey, language); } catch { /* storage blocked */ }
    set({ language });
  },
}));

export function formatLocale(language = useLocale.getState().language) {
  return locales[language];
}

export function translate(message: string, values?: Values, language = useLocale.getState().language): string {
  const template = (language === "en" ? message : messages.get(message)?.[language]) || message;
  return values ? template.replace(/\{(\w+)\}/g, (placeholder, key: string) => String(values[key] ?? placeholder)) : template;
}

export function useText() {
  const language = useLocale((state) => state.language);
  return useCallback((message: string, values?: Values) => translate(message, values, language), [language]);
}
