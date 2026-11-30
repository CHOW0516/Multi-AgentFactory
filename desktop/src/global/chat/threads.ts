import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, useLiveEvents } from "../../api/client";
import type { ActionProposal } from "../../pages/approvals/proposal-types";
import { useAuthStore } from "../../shell/auth-store";

export interface ChatThread {
  id: string;
  kind: "po" | "private";
  title: string | null;
  customer: string | null;
  updated_at: string;
  unread: boolean;
}

export interface ChatEntry {
  id: string;
  kind: "turn" | "po_received" | "po_revision";
  status: "queued" | "complete" | "failed";
  position: number;
  reply_position: number | null;
  created_at: string;
  finished_at: string | null;
  author_id: string | null;
  author: string | null;
  order_id: string | null;
  content: string | null;
  answer: string | null;
  details: {
    tools?: string[];
    po?: string;
    customer?: string;
    revision?: string | null;
    order?: string;
    due_date?: string | null;
  } | null;
  proposal: ActionProposal | null;
}

export interface MessagePage {
  entries: ChatEntry[];
  before: number | null;
}

export function useChatAccount() {
  return useAuthStore((state) => state.user ? `${state.user.id}:${state.user.role}` : null);
}

export const threadsKey = (account: string | null) => ["chat", account, "threads"] as const;
export const messagesKey = (account: string | null, threadId?: string) =>
  threadId ? ["chat", account, "messages", threadId] as const : ["chat", account, "messages"] as const;

export function useThreads() {
  const account = useChatAccount();
  return useQuery({
    queryKey: threadsKey(account), enabled: Boolean(account),
    queryFn: () => apiFetch<ChatThread[]>("/chat/threads"),
    refetchInterval: 12_000,
  });
}

export function useChatMessages(threadId: string) {
  const account = useChatAccount();
  return useInfiniteQuery({
    queryKey: messagesKey(account, threadId), enabled: Boolean(account),
    initialPageParam: null as number | null,
    queryFn: ({ pageParam }) => apiFetch<MessagePage>(
      `/chat/threads/${threadId}/messages${pageParam === null ? "" : `?before=${pageParam}`}`,
    ),
    getNextPageParam: (page) => page.before,
    refetchInterval: (query) => query.state.data?.pages[0]?.entries.some((entry) => entry.status === "queued")
      ? 1_200 : 12_000,
  });
}

export function useChatLiveUpdates() {
  const cache = useQueryClient();
  const account = useChatAccount();
  useLiveEvents(["chat_thread_changed"], ({ data }) => {
    void cache.invalidateQueries({ queryKey: threadsKey(account) });
    void cache.invalidateQueries({ queryKey: messagesKey(account, data.thread_id) });
  });
  useLiveEvents(["chat_proposal_changed"], () => {
    void cache.invalidateQueries({ queryKey: messagesKey(account) });
    void cache.invalidateQueries({ queryKey: ["action-proposals"] });
  });
}

export function createThread(orderId?: string) {
  return apiFetch<ChatThread>("/chat/threads", { method: "POST", body: { order_id: orderId } });
}

export const threadUrl = (id: string) => `/agent-chat?thread=${encodeURIComponent(id)}`;
