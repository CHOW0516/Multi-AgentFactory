// Which rows changed since the last refresh, so a live update can be seen. Cleared after a moment.
import { useEffect, useRef, useState } from "react";

export const HIGHLIGHT_MS = 2400;

/** `scope` names the list being shown: a new filter loads other rows, which is not a change. */
export function useChangedRows<Row>(rows: Row[], {
  scope, ready, rowKey, signature,
}: { scope: string; ready: boolean; rowKey: (row: Row) => string; signature: (row: Row) => string }): Set<string> {
  const previous = useRef<{ scope: string; seen: Map<string, string> } | null>(null);
  const [changed, setChanged] = useState<Set<string>>(() => new Set());
  const describe = useRef({ rowKey, signature });
  describe.current = { rowKey, signature };

  useEffect(() => {
    if (!ready) return;
    const seen = new Map(rows.map((row) => [describe.current.rowKey(row), describe.current.signature(row)]));
    const before = previous.current;
    previous.current = { scope, seen };
    if (before?.scope !== scope) return;
    const found = [...seen].filter(([key, value]) => before.seen.get(key) !== value).map(([key]) => key);
    if (found.length > 0) setChanged(new Set(found));
  }, [rows, scope, ready]);

  useEffect(() => {
    if (changed.size === 0) return;
    const timer = window.setTimeout(() => setChanged(new Set()), HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [changed]);

  return changed;
}
