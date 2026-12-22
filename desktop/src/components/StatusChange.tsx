// The status before and after, when that is what changed.
import { Icon } from "../shell/icons";
import { stateLabel } from "./format";

type Values = Record<string, unknown> | null | undefined;

// Orders record "state"; other records use "status".
function statusOf(values: Values): string | null {
  const status = values?.state ?? values?.status;
  return typeof status === "string" ? status : null;
}

export function hasStatusChange(before: Values, after: Values): boolean {
  return statusOf(after) !== null && statusOf(before) !== statusOf(after);
}

export function StatusChange({ before, after }: { before: Values; after: Values }) {
  const oldStatus = statusOf(before);
  const newStatus = statusOf(after);
  if (newStatus === null || oldStatus === newStatus) return null;
  return (
    <span className="status-change">
      {oldStatus ? <><span className="badge">{stateLabel(oldStatus)}</span><Icon name="arrow-right" size={13} /></> : null}
      <span className="badge badge-action">{stateLabel(newStatus)}</span>
    </span>
  );
}
