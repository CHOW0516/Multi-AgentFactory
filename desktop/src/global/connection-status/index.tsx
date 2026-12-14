import { retryLiveSync, useLiveConnectionStatus, type LiveConnectionStatus } from "../../api/client";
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
  if (!token) return null;
  const [label, description] = labels[status];
  return <div className="live-connection" data-state={status}>
    <span role="status" tabIndex={0} aria-live="polite" aria-atomic="true" data-tooltip={t(label)}>
      <i aria-hidden="true" /><span className="sr-only">{t(label)}. {t(description)}</span>
    </span>
    {status === "stale" && <button type="button" className="button" onClick={retryLiveSync} aria-label={t("Retry live data refresh")}>{t("Retry")}</button>}
  </div>;
}
