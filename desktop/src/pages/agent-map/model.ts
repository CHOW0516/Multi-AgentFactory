import type { AgentMessageEventData, AgentMessageOut, AgentName, AgentSummary } from "../../api/types";
import { messageSentence } from "../../components/AgentBadge";
import { stations, type MapAgent, type MapNode, type Station, type ToolNode } from "../../figures/agent-geometry";

export type Selection =
  | { type: "station"; name: MapAgent }
  | { type: "tool"; name: ToolNode }
  | { type: "rail"; name: Station };
export type Message = (AgentMessageOut | AgentMessageEventData);
export type Parcel = { id: string; link: Station; outbound: boolean; kind: "task" | "result" | "event" | "failed" };
export type ScheduledParcel = Parcel & { start: number; end: number };

const stationNames: ReadonlySet<AgentName> = new Set(stations);
export const isStation = (name: AgentName | null): name is Station => name !== null && stationNames.has(name);
export const messageType = (message: Message) => "type" in message ? message.type : message.message_type;

export function parcelFor(message: Message): Parcel | undefined {
  const type = messageType(message);
  const outbound = type === "task" || (type === "event" && !isStation(message.from_agent));
  const link = outbound ? message.to_agent : message.from_agent;
  if (!isStation(link)) return undefined;
  return { id: message.message_id, link, outbound, kind: message.status === "failed" ? "failed" : type };
}

const travel = 1100;
const gap = 245;

export function scheduleParcel(parcel: Parcel, at: number, lane: Map<Station, ScheduledParcel>): ScheduledParcel {
  const previous = lane.get(parcel.link);
  // Opposing parcels use the same track. Let the preceding parcel clear it before entering.
  const available = previous ? (previous.outbound === parcel.outbound ? previous.start + gap : previous.end + gap) : 0;
  const start = Math.max(at, available);
  const scheduled = { ...parcel, start, end: start + travel };
  lane.set(parcel.link, scheduled);
  return scheduled;
}

export function sortMessages(messages: Message[]) {
  const seen = new Set<string>();
  return [...messages].sort((earlier, later) => Date.parse(earlier.sent_at) - Date.parse(later.sent_at)).filter((message) => {
    if (seen.has(message.message_id) || !Number.isFinite(Date.parse(message.sent_at))) return false;
    seen.add(message.message_id);
    return true;
  });
}

export function replayPlan(messages: Message[]) {
  const ordered = sortMessages(messages);
  const origin = ordered.length ? Date.parse(ordered[0].sent_at) : 0;
  const lane = new Map<Station, ScheduledParcel>();
  let lastStart = 0;
  let lastArrival = 0;
  const parcels = ordered.flatMap((message) => {
    const parcel = parcelFor(message);
    if (!parcel) return [];
    const scheduled = scheduleParcel(parcel, Math.max(lastStart, Date.parse(message.sent_at) - origin), lane);
    lastStart = scheduled.start;
    lastArrival = Math.max(lastArrival, scheduled.end + 250);
    return [scheduled];
  });
  const end = ordered.length ? Date.parse(ordered[ordered.length - 1].sent_at) - origin : 0;
  return { ordered, parcels, end: Math.max(end, lastArrival) };
}

export function pendingTasks(messages: Message[]) {
  const pending = new Map<string, Message>();
  for (const message of sortMessages(messages)) {
    const match = `${message.correlation_id ?? message.order_id ?? message.message_id}:${message.action}`;
    if (messageType(message) === "task") pending.set(match, message);
    if (messageType(message) === "result") {
      if ("in_reply_to" in message && message.in_reply_to) {
        const entry = Array.from(pending).find(([, task]) => task.message_id === message.in_reply_to);
        if (entry) pending.delete(entry[0]);
      }
      pending.delete(match);
    }
  }
  return Array.from(pending.values());
}

/** What an agent is doing now, in words: its newest open task, else its newest message in the last 10 minutes. */
export function currentActivity(messages: Message[], name: string, now = Date.now()): string | null {
  const task = pendingTasks(messages).filter((message) => message.to_agent === name).at(-1);
  if (task) return messageSentence(task);
  const latest = sortMessages(messages).filter((message) => message.from_agent === name).at(-1);
  if (latest && now - Date.parse(latest.sent_at) < 10 * 60_000) return messageSentence(latest);
  return null;
}

export type AgentState = "resting" | "working" | "failed";
export const agentStateNames: Record<AgentState, string> = { failed: "Failed", working: "Working", resting: "Resting" };

/** The state of every agent, for the 3D map and for the list beside it. */
export function agentStates(nodes: MapNode[], summaries: AgentSummary[], live: Message[]): Map<MapNode, AgentState> {
  const lastKind = new Map<MapNode, Parcel["kind"]>();
  for (const message of live) {
    const parcel = parcelFor(message);
    if (parcel) lastKind.set(parcel.link, parcel.kind);
  }
  const states = new Map(nodes.map((node): [MapNode, AgentState] => {
    const kind = lastKind.get(node);
    const busy = kind === "task" || Boolean(summaries.find((summary) => summary.name === node)?.in_progress);
    return [node, kind === "failed" ? "failed" : busy ? "working" : "resting"];
  }));
  // While any agent works, the orchestrator is following that work.
  if ([...states.values()].includes("working")) states.set("orchestrator", "working");
  return states;
}

export const MAX_RECENT_MESSAGES = 150;
// shortcut: FIFO dedup tracks the most recent 20k unique IDs; upgrade to server-backed counters if redeliveries lag by >20k messages.
export const MAX_SEEN_MESSAGES = 20_000;
export const RATE_WINDOW_MS = 60_000;
// 250 ms buckets bound 60 s rate memory to <=241 buckets for arbitrary volumes (expiry precision: 0-250 ms past 60 s; future timestamps clamp to now).
export const RATE_BUCKET_MS = 250;
export const MAX_RATE_BUCKETS = Math.ceil(RATE_WINDOW_MS / RATE_BUCKET_MS) + 1;
export const TRAFFIC_FLUSH_MS = 150;

export interface TrafficSnapshot {
  recent: AgentMessageEventData[];
  rate: number;
  failed: number;
}

export interface TrafficBuffer {
  seen: Set<string>;
  recent: AgentMessageEventData[];
  minuteBuckets: Map<number, number>;
  minuteTotal: number;
  dayStart: number;
  failedToday: number;
  dirty: boolean;
}

function startOfLocalDay(timestamp: number): number {
  return new Date(timestamp).setHours(0, 0, 0, 0);
}

function syncTrafficDay(buffer: TrafficBuffer, now: number): void {
  const today = startOfLocalDay(now);
  if (today > buffer.dayStart) {
    buffer.dayStart = today;
    buffer.failedToday = 0;
  }
}

function pruneRateBuckets(buffer: TrafficBuffer, now: number): void {
  const minBucket = Math.floor((now - RATE_WINDOW_MS) / RATE_BUCKET_MS);
  for (const [bucket, count] of buffer.minuteBuckets) {
    if (bucket < minBucket) {
      buffer.minuteBuckets.delete(bucket);
      buffer.minuteTotal -= count;
    }
  }
}

export function createTrafficBuffer(now = Date.now()): TrafficBuffer {
  return {
    seen: new Set(),
    recent: [],
    minuteBuckets: new Map(),
    minuteTotal: 0,
    dayStart: startOfLocalDay(now),
    failedToday: 0,
    dirty: false,
  };
}

export function ingestTraffic(buffer: TrafficBuffer, message: AgentMessageEventData, now = Date.now()): boolean {
  if (buffer.seen.has(message.message_id)) return false;
  buffer.seen.add(message.message_id);
  if (buffer.seen.size > MAX_SEEN_MESSAGES) {
    const oldest = buffer.seen.values().next().value;
    if (oldest !== undefined) buffer.seen.delete(oldest);
  }
  syncTrafficDay(buffer, now);
  const parsed = Date.parse(message.sent_at);
  const at = Number.isFinite(parsed) ? parsed : now;
  if (at >= now - RATE_WINDOW_MS) {
    const bucket = Math.floor(Math.min(at, now) / RATE_BUCKET_MS);
    buffer.minuteBuckets.set(bucket, (buffer.minuteBuckets.get(bucket) ?? 0) + 1);
    buffer.minuteTotal++;
    if (buffer.minuteBuckets.size > MAX_RATE_BUCKETS) pruneRateBuckets(buffer, now);
  }
  if (message.status === "failed" && at >= buffer.dayStart) buffer.failedToday++;
  buffer.recent.push(message);
  if (buffer.recent.length > MAX_RECENT_MESSAGES) {
    buffer.recent.splice(0, buffer.recent.length - MAX_RECENT_MESSAGES);
  }
  buffer.dirty = true;
  return true;
}

export function snapshotTraffic(
  buffer: TrafficBuffer,
  now = Date.now(),
  previous?: TrafficSnapshot,
): TrafficSnapshot {
  syncTrafficDay(buffer, now);
  pruneRateBuckets(buffer, now);
  const rate = buffer.minuteTotal;
  const failed = buffer.failedToday;
  if (buffer.dirty) {
    buffer.dirty = false;
    return { recent: buffer.recent.slice(), rate, failed };
  }
  if (previous && previous.rate === rate && previous.failed === failed) return previous;
  return { recent: previous ? previous.recent : buffer.recent.slice(), rate, failed };
}

export function eventToMessage(event: AgentMessageEventData): AgentMessageOut {
  return { ...event, message_type: event.type, cost_usd: String(event.cost_usd) };
}
