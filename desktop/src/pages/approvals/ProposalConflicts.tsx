import { formatLocale, useText } from "../../i18n/locale";
import type { ActionProposal } from "./proposal-types";

export function ProposalConflicts({ proposal }: { proposal: ActionProposal }) {
  const t = useText();
  if (proposal.kind !== "schedule" || !proposal.conflicts?.length) return null;
  const format = new Intl.DateTimeFormat(formatLocale(), {
    dateStyle: "short", timeStyle: "short", timeZone: proposal.change.timezone,
  });
  return <div className="chat-conflicts">
    <strong>{t("Overlapping proposals awaiting review")}</strong>
    <ul>{proposal.conflicts.map((conflict, index) =>
      <li key={`${conflict.proposal_id}-${index}`}>
        {conflict.order} · {conflict.machine} · {format.formatRange(new Date(conflict.start), new Date(conflict.end))}
      </li>)}</ul>
    <small>{t("Pending proposals do not reserve machine time.")}</small>
  </div>;
}
