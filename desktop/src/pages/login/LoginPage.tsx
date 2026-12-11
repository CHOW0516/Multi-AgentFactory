import { useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ApiError, apiFetch } from "../../api/client";
import type { TokenResponse } from "../../api/types";
import { useAuthStore } from "../../shell/auth-store";
import { Icon } from "../../shell/icons";
import { LanguagePicker } from "../../i18n/LanguagePicker";
import { useLocale, useText } from "../../i18n/locale";
import "../../components/components.css";

export function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const login = useAuthStore((state) => state.login);
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo = (location.state as { from?: string } | null)?.from;
  const { language, select } = useLocale();
  const t = useText();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await apiFetch<TokenResponse>("/auth/login", { method: "POST", body: { email: email.trim(), password } });
      await login(response.access_token, response.user);
      navigate(returnTo && returnTo !== "/login" ? returnTo : "/", { replace: true });
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) setError("Wrong email or password.");
      else if (caught instanceof ApiError) setError(caught.message);
      else setError("Cannot reach the server. Check that it is running.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-screen">
      <section className="login-showcase" aria-hidden="true">
        <div className="login-showcase-brand">
          <span className="shell-brand-icon"><Icon name="factory" size={18} /></span>
          <span>Factory Commit</span>
        </div>
        <div className="login-showcase-copy">
          <h2>{t("From customer PO to a confirmed plan")}</h2>
          <p>{t("Coordinate live PLC shop-floor telemetry, material stock holds, multi-agent planning, and human approvals in one workspace.")}</p>
          <div className="login-pillars">
            <div className="login-pillar">
              <strong>{t("Live shop floor")}</strong>
              <span>{t("Isometric fleet state and read-only Modbus PLC feeds")}</span>
            </div>
            <div className="login-pillar">
              <strong>{t("Multi-agent planning")}</strong>
              <span>{t("Order, material, and schedule agents with Ping guidance")}</span>
            </div>
            <div className="login-pillar">
              <strong>{t("Human sign-off")}</strong>
              <span>{t("Transparent trade-offs, overtime cost, and energy impact")}</span>
            </div>
          </div>
        </div>
        <div className="small muted">{t("Factory Commit Desktop Operations Console")}</div>
      </section>

      <div className="login-form-pane">
        <form className="card" onSubmit={submit} aria-label={t("Log in")}>
          <div className="login-form-head">
            <div>
              <h1>Factory Commit</h1>
              <p>{t("Sign in to your workspace")}</p>
            </div>
            <span className="shell-brand-icon"><Icon name="factory" size={17} /></span>
          </div>
          <LanguagePicker value={language} onChange={select} />
          <div className="field">
            <label htmlFor="login-email">{t("Email")}</label>
            <input id="login-email" type="email" autoComplete="username" value={email}
              onChange={(event) => setEmail(event.target.value)} required autoFocus />
          </div>
          <div className="field">
            <label htmlFor="login-password">{t("Password")}</label>
            <input id="login-password" type="password" autoComplete="current-password" value={password}
              onChange={(event) => setPassword(event.target.value)} required />
          </div>
          {error ? <p className="error-text" role="alert">{t(error)}</p> : null}
          <button className="button button-primary" type="submit" disabled={busy} style={{ width: "100%", justifyContent: "center" }}>
            {t(busy ? "Logging in…" : "Log in")}
          </button>
        </form>
      </div>
    </div>
  );
}
