// A coloured first letter for people and customers, an agent mark for AI agents.
import { Icon } from "../shell/icons";

const AVATAR_COLOURS = ["#1a73e8", "#16a765", "#e8710a", "#a142f4", "#d93025", "#12b5cb", "#f538a0", "#5f6368"];

export function avatarColour(name: string): string {
  let total = 0;
  for (const character of name) total += character.charCodeAt(0);
  return AVATAR_COLOURS[total % AVATAR_COLOURS.length];
}

export function Avatar({ name, agent = false }: { name: string; agent?: boolean }) {
  if (agent) return <span className="avatar avatar-agent" aria-hidden="true"><Icon name="agents" size={14} /></span>;
  return <span className="avatar" style={{ background: avatarColour(name) }} aria-hidden="true">{(name.trim()[0] ?? "?").toUpperCase()}</span>;
}
