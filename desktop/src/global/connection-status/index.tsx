import { retryLiveSync, useLiveConnectionStatus, type LiveConnectionStatus } from "../../api/client";
import { useAuthStore } from "../../shell/auth-store";
import "./connection-status.css";
import { useText } from "../../i18n/locale";

const labels: Record<LiveConnectionStatus, [string, string, string]> = {
  demo: ["Demo updates", "Live activity is simulated.", "Demo"],
  disconnected: ["Live disconnected", "Live updates are disconnected. Displayed data may be stale.", "Disconnected"],
  connecting: ["Live connecting", "Connecting to live updates. Displayed data may be stale.", "Connecting"],
  reconnecting: ["Live reconnecting", "Live updates were interrupted. Displayed data may be stale.", "Reconnecting"],
  recovering: ["Live refreshing", "Live updates reconnected. Refreshing current data.", "Refreshing"],
  live: ["Live connected", "Live updates are connected. Activity counts reflect events observed this session.", "Live"],
  stale: ["Live data stale", "Live updates are connected, but current data could not be refreshed. Retry the refresh.", "Data stale"],
};

export default function ConnectionStatus() {
  const t = useText();
  const status = useLiveConnectionStatus();
  const token = useAuthStore((state) => state.token);
  if (!token) return null;
  const [label, description, compact] = labels[status];
  return <div className="live-connection" data-state={status}>
    <span role="status" aria-live="polite" aria-atomic="true" data-tooltip={t(description)}>
      <i aria-hidden="true" /><span className="live-connection-label">{t(label)}</span>
      <span className="live-connection-compact" aria-hidden="true">{t(compact)}</span><span className="sr-only">. {t(description)}</span>
    </span>
    {status === "stale" && <button type="button" className="button" onClick={retryLiveSync} aria-label={t("Retry live data refresh")}>{t("Retry")}</button>}
  </div>;
}
