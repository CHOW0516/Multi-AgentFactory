import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../api/client";
import { QueryState } from "../../components/QueryState";
import { Select } from "../../components/Select";
import { LanguagePicker } from "../../i18n/LanguagePicker";
import { errorText } from "../../components/server-text";
import { languages, useText, type ChatLanguage } from "../../i18n/locale";
import { preferenceKey, usePreferences, type Preferences } from "../../i18n/preferences";
import { useAuthStore } from "../../shell/auth-store";
import type { ThemeName } from "../../theme/theme-store";

export function PreferencesTab() {
  const query = usePreferences();
  return <QueryState query={query}>{(preferences) => <PreferencesForm preferences={preferences} />}</QueryState>;
}

function PreferencesForm({ preferences }: { preferences: Preferences }) {
  const [values, setValues] = useState(preferences);
  const prevPrefs = useRef(preferences);
  const userId = useAuthStore((state) => state.user?.id);
  const isAdmin = useAuthStore((state) => state.user?.role === "admin");
  const cache = useQueryClient();
  const t = useText();
  useEffect(() => {
    const changed: Partial<Preferences> = {};
    for (const key of Object.keys(preferences) as (keyof Preferences)[]) {
      if (preferences[key] !== prevPrefs.current[key]) Object.assign(changed, { [key]: preferences[key] });
    }
    prevPrefs.current = preferences;
    if (Object.keys(changed).length) setValues((current) => ({ ...current, ...changed }));
  }, [preferences]);
  const save = useMutation({
    mutationFn: (patch: Partial<Preferences>) => apiFetch<Preferences>("/me/preferences", { method: "PATCH", body: patch }),
    onMutate: (patch) => {
      const previous = cache.getQueryData<Preferences>(preferenceKey(userId));
      if (previous && "show_ping_mascot" in patch && patch.show_ping_mascot !== undefined) {
        cache.setQueryData(preferenceKey(userId), { ...previous, show_ping_mascot: patch.show_ping_mascot });
      }
      return { previous };
    },
    onSuccess: (saved) => cache.setQueryData(preferenceKey(userId), saved),
    onError: (_error, patch, context) => {
      if (context?.previous) {
        cache.setQueryData(preferenceKey(userId), context.previous);
        if ("show_ping_mascot" in patch) {
          setValues((current) => ({ ...current, show_ping_mascot: context.previous!.show_ping_mascot }));
        }
      }
    },
  });
  return <form className="card compact stack" onSubmit={(event) => { event.preventDefault(); save.mutate(values); }}>
    <h2 className="section-title">{t("My preferences")}</h2>
    <div className="grid-2">
      <LanguagePicker value={values.language} onChange={(language) => setValues({ ...values, language })} />
      <label className="field"><span>{t("Chat reply language")}</span>
        <Select value={values.chat_language} onChange={(event) => setValues({ ...values, chat_language: event.target.value as ChatLanguage })}>
          <option value="auto">{t("Auto")}</option>
          {Object.entries(languages).map(([key, value]) => <option key={key} value={key} lang={key}>{value}</option>)}
        </Select>
      </label>
      <label className="field"><span>{t("Theme")}</span>
        <Select value={values.theme} onChange={(event) => setValues({ ...values, theme: event.target.value as ThemeName })}>
          <option value="light">{t("Light")}</option><option value="dark">{t("Dark")}</option>
        </Select>
      </label>
      <div className="switch-list">
        <label className="switch-row">{t("Show notification popups")}<input type="checkbox" className="switch" checked={values.popups}
          onChange={(event) => setValues({ ...values, popups: event.target.checked })} /></label>
        {isAdmin && <label className="switch-row">{t("All department alerts (POs, reviews, approvals, purchases)")}<input type="checkbox" className="switch" checked={values.all_alerts ?? true} data-testid="pref-all-alerts"
          onChange={(event) => setValues({ ...values, all_alerts: event.target.checked })} /></label>}
        <label className="switch-row">{t("Show Ping mascot")}<input type="checkbox" className="switch" checked={values.show_ping_mascot ?? true} data-testid="pref-show-ping-mascot"
          disabled={save.isPending}
          onChange={(event) => {
            const next = event.target.checked;
            setValues((current) => ({ ...current, show_ping_mascot: next }));
            save.mutate({ show_ping_mascot: next });
          }} /></label>
        <small className="muted">{t("Ping stays available in the top bar (Ctrl+Shift+A).")}</small>
        <label className="switch-row">{t("Problem spots glow")}<input type="checkbox" className="switch" checked={values.ping_guide ?? true} data-testid="pref-ping-guide"
          onChange={(event) => setValues({ ...values, ping_guide: event.target.checked })} /></label>
      </div>
    </div>
    <div className="row">
      <button type="submit" className="button button-primary" disabled={save.isPending}>{t("Save")}</button>
      {save.isSuccess && <span role="status">{t("Settings saved")}</span>}
      {save.isError && <span role="alert" className="error-text">{t(errorText(save.error))}</span>}
    </div>
  </form>;
}

interface Policy {
  reminder_hours: number;
  escalation_hours: number;
  backup_approver_id: string | null;
  eligible_backups: { id: string; name: string }[];
}

export function TeamApprovalsTab() {
  const query = useQuery({ queryKey: ["approval-policy"], queryFn: () => apiFetch<Policy>("/approval-policy") });
  return <QueryState query={query}>{(policy) => <PolicyForm policy={policy} />}</QueryState>;
}

function PolicyForm({ policy }: { policy: Policy }) {
  const [reminder, setReminder] = useState(String(policy.reminder_hours));
  const [escalation, setEscalation] = useState(String(policy.escalation_hours));
  const [backup, setBackup] = useState(policy.backup_approver_id ?? "");
  const cache = useQueryClient();
  const t = useText();
  const orderError = Number(escalation) < Number(reminder);
  const save = useMutation({
    mutationFn: () => apiFetch<Policy>("/approval-policy", {
      method: "PATCH", body: { reminder_hours: Number(reminder), escalation_hours: Number(escalation), backup_approver_id: backup || null },
    }),
    onSuccess: (saved) => {
      cache.setQueryData(["approval-policy"], saved);
      void cache.invalidateQueries({ queryKey: ["settings"] });
    },
  });
  return <form className="card compact stack" onSubmit={(event) => { event.preventDefault(); if (!orderError) save.mutate(); }}>
    <h2 className="section-title">{t("Team approvals")}</h2>
    <div className="grid-2">
      <label className="field">{t("Reminder after (hours)")}
        <input type="number" min="0" max="8760" step="any" required value={reminder} onChange={(event) => setReminder(event.target.value)} />
      </label>
      <label className="field">{t("Escalate after (hours)")}
        <input type="number" min="0" max="8760" step="any" required value={escalation} onChange={(event) => setEscalation(event.target.value)}
          aria-invalid={orderError} aria-describedby={orderError ? "escalation-order-error" : undefined} />
        {orderError && <span id="escalation-order-error" className="error-text">{t("Escalation must be at or after the reminder")}</span>}
      </label>
      <label className="field">{t("Backup approver")}
        <Select value={backup} onChange={(event) => setBackup(event.target.value)}>
          <option value="">{t("None")}</option>
          {policy.backup_approver_id && !policy.eligible_backups.some((item) => item.id === policy.backup_approver_id) &&
            <option value={policy.backup_approver_id}>{t("Existing backup")}</option>}
          {policy.eligible_backups.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select>
      </label>
    </div>
    <div className="row">
      <button type="submit" className="button button-primary" disabled={save.isPending || orderError}>{t("Save")}</button>
      {save.isSuccess && <span role="status">{t("Settings saved")}</span>}
      {save.isError && <span role="alert" className="error-text">{t(errorText(save.error))}</span>}
    </div>
  </form>;
}
