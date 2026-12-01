// Small "which agent did this" badge. Links to that agent on the Agent Map when the user can open it.
import { Link } from "react-router-dom";
import type { AgentName, LocalizedMessage } from "../api/types";
import { Icon } from "../shell/icons";
import { useCan } from "./roles";
import { translate, useLocale, useText } from "../i18n/locale";

export const AGENT_LABELS: Record<string, string> = {
  orchestrator: "Orchestrator", order: "Order agent", material: "Material agent", planning: "Planning agent",
  plc: "PLC adapter", monitoring: "Monitoring agent", maintenance: "Maintenance agent", simulator: "Simulator",
  quality: "Quality agent (retired)",
};

export function isAgentName(name: string | null | undefined): name is AgentName {
  return Boolean(name && name in AGENT_LABELS);
}

/** `link` false renders plain text, for places that are already inside a button. */
export function AgentBadge({ agent, link = true }: { agent: string | null | undefined; link?: boolean }) {
  const t = useText();
  const canOpenMap = useCan("agent_map.view");
  if (!isAgentName(agent)) return null;
  const content = <><Icon name="agents" size={12} />{t(AGENT_LABELS[agent])}</>;
  if (!link || !canOpenMap) return <span className="badge agent-badge" data-testid="agent-badge">{content}</span>;
  return <Link className="badge agent-badge" data-testid="agent-badge" to={`/agent-map?agent=${agent}`}
    title={t("Open {agent} on the Agent Map", { agent: t(AGENT_LABELS[agent]) })}>{content}</Link>;
}

/** The plain-English sentence for an agent message; older servers send none. */
export function messageSentence(message: { summary?: string; action: string; message_template?: LocalizedMessage | null }): string {
  if (message.summary && useLocale.getState().language === "en") return message.summary;
  if (message.message_template) return messageText(message.message_template);
  if (message.summary) return message.summary;
  const words = message.action.replace(/^event\./, "").replaceAll(".", " ").replaceAll("_", " ");
  return translate(words.charAt(0).toUpperCase() + words.slice(1));
}

export function messageText(template: LocalizedMessage) {
  const values = { ...template.values };
  for (const key of ["action", "status", "approval", "step", "verdict", "condition"] as const) {
    if (typeof values[key] === "string") {
      const value = values[key];
      values[key] = translate(value[0]?.toUpperCase() + value.slice(1));
      if (useLocale.getState().language === "en") values[key] = value;
    }
  }
  if (values.order === "an order") values.order = translate("an order");
  if (values.machine === "a machine") values.machine = translate("a machine");
  return translate(template.key, values);
}
