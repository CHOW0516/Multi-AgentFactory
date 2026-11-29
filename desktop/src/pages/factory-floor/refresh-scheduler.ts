import type { QueryClient, QueryKey } from "@tanstack/react-query";

export const FLOOR_REFRESH_MS = 1000;

/**
 * Turns bursts of "something changed" signals into bounded refetches of one query: at most one
 * request per interval, never a second one while the last is still loading (so slow responses are
 * not cancelled and restarted forever), and one trailing refetch for signals that arrived meanwhile.
 */
export function createRefresher(client: QueryClient, queryKey: QueryKey, interval = FLOOR_REFRESH_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = -Infinity;
  let loading = false;
  let dirty = false;

  function arm() {
    if (timer !== undefined || loading || !dirty) return;
    timer = setTimeout(run, Math.max(0, last + interval - Date.now()));
  }
  function run() {
    timer = undefined;
    dirty = false;
    loading = true;
    last = Date.now();
    void client.invalidateQueries({ queryKey }).finally(() => { loading = false; arm(); });
  }
  return {
    request() { dirty = true; arm(); },
    stop() { clearTimeout(timer); timer = undefined; dirty = false; },
  };
}
