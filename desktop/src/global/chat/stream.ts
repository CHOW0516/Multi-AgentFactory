// Structured proposals come from the API as separate frames, never from model-generated Markdown.
import { API_BASE_URL, ApiError, USE_MOCKS, apiFetch } from "../../api/client";
import { useAuthStore } from "../../shell/auth-store";
import type { ActionProposal } from "../../pages/approvals/proposal-types";
import type { ChatLanguage } from "../../i18n/locale";

interface Options {
  replyLanguage?: ChatLanguage;
  previousProposalId?: string;
  onProposal?(proposal: ActionProposal): void;
}
export type StreamChat = (message: string, orderId: string | null, onChunk: (text: string) => void, signal?: AbortSignal, options?: Options) => Promise<void>;

const TOOL_PREFIX = "[tool] ";

/** Separates "[tool] ..." lines from the answer text. */
export function splitToolLines(text: string): { tools: string[]; answer: string } {
  const tools: string[] = [];
  const answerLines: string[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith(TOOL_PREFIX)) tools.push(line.slice(TOOL_PREFIX.length).trim());
    else answerLines.push(line);
  }
  return { tools, answer: answerLines.join("\n").trim() };
}

export const streamChat: StreamChat = async (message, orderId, onChunk, signal, options) => {
  const body = { message, order_id: orderId, request_id: crypto.randomUUID(),
    previous_proposal_id: options?.previousProposalId, reply_language: options?.replyLanguage };
  if (USE_MOCKS) {
    const reply = await apiFetch<string>("/chat", { method: "POST", body });
    for (const piece of reply.match(/[\s\S]{1,12}/g) ?? []) {
      if (signal?.aborted) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
      onChunk(piece);
    }
    return;
  }
  const token = useAuthStore.getState().token;
  const response = await fetch(`${API_BASE_URL}/api/chat`, {
    method: "POST", signal,
    headers: { "Content-Type": "application/json", Accept: "application/x-ndjson", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  if (response.status === 401) useAuthStore.getState().logout();
  if (!response.ok || !response.body) throw new ApiError(response.status, `Chat failed (${response.status})`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const structured = response.headers.get("content-type")?.includes("application/x-ndjson");
  let remaining = "";
  function onFrame(line: string) {
    if (!line.trim()) return;
    const frame = JSON.parse(line) as { type: "text" | "tool"; data: string } | { type: "proposal"; data: ActionProposal };
    if (frame.type === "proposal") options?.onProposal?.(frame.data);
    else if (frame.type === "tool") onChunk(`[tool] ${frame.data}\n`);
    else if (frame.type === "text") onChunk(frame.data);
  }
  for (;;) {
    const { done, value } = await reader.read();
    const chunk = decoder.decode(value, { stream: !done });
    if (structured) {
      const lines = (remaining + chunk).split("\n");
      remaining = lines.pop() ?? "";
      lines.forEach(onFrame);
      if (done) onFrame(remaining);
    } else if (chunk) onChunk(chunk);
    if (done) break;
  }
};
