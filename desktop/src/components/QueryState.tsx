// Loading skeleton, error with retry, and empty states for a TanStack query.
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useText } from "../i18n/locale";
import { errorText, keepsData } from "./server-text";

export function LoadingSkeleton({ rows = 4 }: { rows?: number }) {
  const t = useText();
  return (
    <div className="skeleton-block" aria-busy="true" aria-label={t("Loading")}>
      {Array.from({ length: rows }, (_unused, index) => <div key={index} className="skeleton-line" />)}
    </div>
  );
}

/** `stale`: older data is still shown below this message. */
export function ErrorState({ error, onRetry, stale }: { error: unknown; onRetry?: () => void; stale?: boolean }) {
  const t = useText();
  return (
    <div className="error-state" role="alert">
      <p>{t(stale ? "Could not refresh this. What you see may be out of date." : "Could not load this.")} {errorText(error)}</p>
      {onRetry ? <button type="button" className="button" onClick={onRetry}>{t("Retry")}</button> : null}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="empty-state">{children}</p>;
}

/** Renders loading / error states, then `children(data)` once the query has data.
 * A failed refresh keeps the data on screen, and with it what someone is typing. */
export function QueryState<Data>({ query, children, rows }: {
  query: UseQueryResult<Data>;
  children: (data: Data) => ReactNode;
  rows?: number;
}) {
  if (query.isPending) return <LoadingSkeleton rows={rows} />;
  const stale = query.isError && query.data !== undefined && keepsData(query.error);
  if (query.isError && !stale) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return <>{stale ? <ErrorState error={query.error} stale onRetry={() => void query.refetch()} /> : null}{children(query.data as Data)}</>;
}
