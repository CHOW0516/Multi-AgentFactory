import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ApiError, apiFetch } from "../../api/client";
import type { TokenResponse } from "../../api/types";
import { serverText } from "../../components/server-text";
import { useAuthStore } from "../../shell/auth-store";
import logo from "../../shell/logo.svg";
import { chooseLanguageAtLogin, formatLocale, languages, useLocale, useText, type Language } from "../../i18n/locale";
import { WalkingPing } from "./WalkingPing";
import "./login.css";

const languageCodes = Object.keys(languages) as Language[];
const knobMarks: Record<Language, string> = { en: "EN", "zh-Hans": "中文", ms: "BM" };

function PanelClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 10_000);
    return () => window.clearInterval(timer);
  }, []);
  return <span>{now.toLocaleTimeString(formatLocale(), { hour: "2-digit", minute: "2-digit", hour12: false })}</span>;
}

function LanguageKnob() {
  const t = useText();
  const language = useLocale((state) => state.language);
  const nextLanguage = languageCodes[(languageCodes.indexOf(language) + 1) % languageCodes.length];
  return (
    <div className="login-knob" role="radiogroup" aria-labelledby="login-language" data-language={language}>
      <span id="login-language" className="login-knob-name">{t("App language")}</span>
      {languageCodes.map((code) => (
        <label key={code} data-mark={code} lang={code}>
          <input type="radio" name="app-language" className="sr-only" aria-label={languages[code]} value={code}
            checked={language === code} onChange={() => chooseLanguageAtLogin(code)} />
          <span aria-hidden="true">{knobMarks[code]}</span>
        </label>
      ))}
      {/* A mouse shortcut only: the radio buttons above already serve the keyboard and screen readers. */}
      <div className="login-knob-dial" aria-hidden="true" onClick={() => chooseLanguageAtLogin(nextLanguage)} />
    </div>
  );
}

export function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const login = useAuthStore((state) => state.login);
  const sessionEnded = useAuthStore((state) => state.sessionEnded);
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo = (location.state as { from?: string } | null)?.from;
  const t = useText();
  const server = useQuery({
    queryKey: ["login-server-health"], queryFn: ({ signal }) => apiFetch("/health", { signal }),
    refetchInterval: 10_000, retry: false, networkMode: "always",
  });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await apiFetch<TokenResponse>("/auth/login", {
        method: "POST", body: { email: email.trim(), password }, signal: AbortSignal.timeout(90_000), // a sleeping server needs up to a minute
      });
      if (!response.access_token) throw new Error("The answer did not come from the server."); // such as a hotel or office network page
      await login(response.access_token, response.user);
      navigate(returnTo && returnTo !== "/login" ? returnTo : "/", { replace: true });
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) setError("Wrong email or password.");
      else if (caught instanceof ApiError) setError(serverText(caught.message));
      else setError("Cannot reach the server. Check that it is running.");
    } finally {
      setBusy(false);
    }
  }

  const [lamp, status] = busy ? ["amber", "Logging in…"]
    : error ? ["red", "Log in failed"]
    : server.isPending ? ["amber", "Connecting to server"]
    : server.isError ? ["red", "Server offline"]
    : ["green", "Server online"];

  return (
    <div className="login-panel" data-lamp={lamp}>
      <div className="login-lamps" aria-hidden="true"><i data-colour="red" /><i data-colour="amber" /><i data-colour="green" /></div>
      <form className="login-plate" onSubmit={submit} aria-label={t("Log in")}>
        <header>
          <span className="login-brand"><img className="shell-brand-icon" src={logo} alt="" />Factory Commit</span>
          <span className="login-engraving">{t("Operator panel")}</span>
        </header>
        <div className="login-display">
          <div className="login-display-bar"><span role="status"><i aria-hidden="true" />{t(status)}</span><PanelClock /></div>
          <h1>{t("Operator log in")}</h1>
          <div className="field">
            <label htmlFor="login-email">{t("Email")}</label>
            <input id="login-email" type="email" autoComplete="username" value={email}
              onChange={(event) => { setEmail(event.target.value); setError(null); }} required autoFocus />
          </div>
          <div className="field">
            <label htmlFor="login-password">{t("Password")}</label>
            <input id="login-password" type="password" autoComplete="current-password" value={password}
              onChange={(event) => { setPassword(event.target.value); setError(null); }} required />
          </div>
          {error ? <p className="error-text" role="alert">{t(error)}</p>
            : <p role={sessionEnded ? "status" : undefined}>{t(sessionEnded ? "Your session has ended. Log in again to continue." : "Enter your details, then press the green button.")}</p>}
        </div>
        <div className="login-controls">
          <LanguageKnob />
          <button className="login-start" type="submit" disabled={busy}>{t(busy ? "Logging in…" : "Log in")}</button>
        </div>
      </form>
      <WalkingPing />
    </div>
  );
}
