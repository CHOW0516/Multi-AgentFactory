import { useId } from "react";
import { Select } from "../components/Select";
import { languages, useText, type Language } from "./locale";

export function LanguagePicker({ value, onChange }: { value: Language; onChange(value: Language): void }) {
  const t = useText();
  const id = useId();
  return <div className="field">
    <label htmlFor={id}>{t("App language")}</label>
    <Select id={id} value={value} onChange={(event) => onChange(event.target.value as Language)}>
      {Object.entries(languages).map(([value, label]) => <option key={value} value={value} lang={value}>{label}</option>)}
    </Select>
  </div>;
}
