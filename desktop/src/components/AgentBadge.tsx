// Small "which agent did this" badge. Links to that agent on the Agent Map when the user can open it.
import { Link } from "react-router-dom";
import type { AgentName } from "../api/types";
import { Icon } from "../shell/icons";
import { useHasRole } from "./roles";

export const AGENT_LABELS: Record<string, string> = {
  orchestrator: "Orchestrator", order: "Order agent", material: "Material agent", planning: "Planning agent",
  quality: "Quality agent", monitoring: "Monitoring agent", maintenance: "Maintenance agent", simulator: "Simulator",
};

export function isAgentName(name: string | null | undefined): name is AgentName {
  return Boolean(name && name in AGENT_LABELS);
}

/** `link` false renders plain text, for places that are already inside a button. */
export function AgentBadge({ agent, link = true }: { agent: string | null | undefined; link?: boolean }) {
  const canOpenMap = useHasRole("manager", "planner");
  if (!isAgentName(agent)) return null;
  const content = <><Icon name="agents" size={12} />{AGENT_LABELS[agent]}</>;
  if (!link || !canOpenMap) return <span className="badge agent-badge" data-testid="agent-badge">{content}</span>;
  return <Link className="badge agent-badge" data-testid="agent-badge" to={`/agent-map?agent=${agent}`}
    title={`Open the ${AGENT_LABELS[agent]} on the Agent Map`}>{content}</Link>;
}

/** The plain-English sentence for an agent message; older servers send none. */
export function messageSentence(message: { summary?: string; action: string }): string {
  if (message.summary) return message.summary;
  const words = message.action.replace(/^event\./, "").replaceAll(".", " ").replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
