import { useEffect, useState } from "react";
import { refreshAppData, useLiveConnectionStatus, type LiveConnectionStatus } from "../../api/client";
import { Icon } from "../../shell/icons";
import { useAuthStore } from "../../shell/auth-store";
import "./connection-status.css";
import { useText } from "../../i18n/locale";

const labels: Record<LiveConnectionStatus, [string, string]> = {
  demo: ["Demo updates", "Live activity is simulated."],
  disconnected: ["Live disconnected", "Live updates are disconnected. Displayed data may be stale."],
  connecting: ["Live connecting", "Connecting to live updates. Displayed data may be stale."],
  reconnecting: ["Live reconnecting", "Live updates were interrupted. Displayed data may be stale."],
  recovering: ["Live refreshing", "Live updates reconnected. Refreshing current data."],
  live: ["Live connected", "Live updates are connected. Activity counts reflect events observed this session."],
  stale: ["Live data stale", "Live updates are connected, but current data could not be refreshed. Retry the refresh."],
};

export default function ConnectionStatus() {
  const t = useText();
  const status = useLiveConnectionStatus();
  const token = useAuthStore((state) => state.token);
  const [result, setResult] = useState<"idle" | "pending" | "success" | "failed">("idle");
  useEffect(() => {
    if (result !== "success" && result !== "failed") return;
    const timer = window.setTimeout(() => setResult("idle"), result === "success" ? 1800 : 5000);
    return () => window.clearTimeout(timer);
  }, [result]);
  if (!token) return null;
  const [label, description] = labels[status];
  const busy = result === "pending" || status === "recovering";
  const action = t(status === "stale" ? "Retry live data refresh" : "Refresh app data");
  const feedback = busy ? t("Refreshing") : result === "success" ? t("Data refreshed")
    : result === "failed" ? t("Some data could not be refreshed. Try again.") : "";
  return <div className="live-connection" data-state={status}>
    <span role="status" tabIndex={0} aria-live="polite" aria-atomic="true" data-tooltip={t(label)}>
      <i aria-hidden="true" /><span className="live-connection-label">{t(label)}</span><span className="sr-only">. {t(description)}</span>
    </span>
    <button type="button" className="icon-button app-refresh" disabled={busy}
      aria-busy={busy} aria-label={action} data-tooltip={feedback || action} data-result={result}
      onClick={async () => {
        setResult("pending");
        setResult(await refreshAppData() ? "success" : "failed");
      }}>
      <Icon name={busy ? "refresh" : result === "success" ? "check" : result === "failed" ? "warning" : "refresh"} />
    </button>
    <span className="sr-only" aria-live="polite">{feedback}</span>
  </div>;
}
