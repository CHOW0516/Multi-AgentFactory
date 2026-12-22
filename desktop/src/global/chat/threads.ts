import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { apiFetch, useLiveEvents } from "../../api/client";
import type { NotificationOut } from "../../api/types";
import type { ActionProposal } from "../../pages/approvals/proposal-types";
import { useAuthStore } from "../../shell/auth-store";
import type { OpenPage } from "./open-page";

export interface LiveToolStep {
  tool: string;
  label: string;
  done: boolean;
}

export interface LiveTurnProgress {
  steps: LiveToolStep[];
  streamText: string;
}

export interface ChatThread {
  id: string;
  kind: "po" | "private";
  title: string | null;
  customer: string | null;
  updated_at: string;
  last_message_at?: string | null;
  unread: boolean;
  order_id?: string | null;
  order_number?: string | null;
  archived?: boolean;
}

export interface ChatEntry {
  id: string;
  kind: "turn" | "po_received" | "po_revision" | "dfm_completed" | "materials_ready";
  status: "queued" | "running" | "complete" | "failed";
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
    links?: { label: string; to: string }[];
    stop?: string;
    summarised?: boolean;
    omitted_turns?: number;
    bundle_id?: string;
    proposal_ids?: string[];
    po?: string;
    customer?: string;
    revision?: string | null;
    order?: string;
    due_date?: string | null;
  } | null;
  proposal: ActionProposal | null;
  proposals?: ActionProposal[];
}

interface MessagePage {
  entries: ChatEntry[];
  before: number | null;
  notices?: POChatNotice[];
  updates?: POChatUpdate[];
}

export interface POChatNotice extends NotificationOut {
  action_label: string | null;
  action_path?: string | null;
  workflow_code?: string | null;
  outcome?: string | null;
  timeline_detail?: string | null;
  duplicate?: boolean;
  replaces: ChatEntry["kind"][];
}

export interface POChatUpdate {
  id: string;
  created_at: string;
  kind: string;
  revision?: string | null;
  reason?: string | null;
  planned_start?: string | null;
  recipient?: string | null;
  shortages?: { quantity: string; unit: string; material: string }[];
  replaces: ChatEntry["kind"][];
}

function chatAccount({ user }: ReturnType<typeof useAuthStore.getState>) {
  return user ? `${user.id}:${user.role}` : null;
}

export function useChatAccount() {
  return useAuthStore(chatAccount);
}

export function isCurrentChatAccount(account: string | null) {
  return account !== null && account === chatAccount(useAuthStore.getState());
}

export const threadsKey = (account: string | null) => ["chat", account, "threads"] as const;
export const noticeThreadsKey = (account: string | null) => [...threadsKey(account), "notices"] as const;
export const messagesKey = (account: string | null, threadId?: string) =>
  threadId ? ["chat", account, "messages", threadId] as const : ["chat", account, "messages"] as const;

export function postChatMessage(threadId: string, body: { request_id: string; message: string }, page?: OpenPage | null) {
  return apiFetch<{ id: string; request_id: string }>("/chat", {
    method: "POST", body: { ...body, thread_id: threadId, ...(page ? { page } : {}) },
  });
}

export function cacheFirstMessage(cache: QueryClient, account: string | null, threadId: string, id: string, content: string) {
  const user = useAuthStore.getState().user;
  cache.setQueryData<InfiniteData<MessagePage>>(messagesKey(account, threadId), (previous) => {
    if (previous?.pages.some((page) => page.entries.length > 0)) return previous;
    return { pageParams: [null], pages: [{ before: null, entries: [{
      id, kind: "turn", status: "queued", position: 0, reply_position: null,
      created_at: new Date().toISOString(), finished_at: null, author_id: user?.id ?? null,
      author: user?.name ?? null, content, answer: null, order_id: null, details: null, proposal: null,
    }] }] };
  });
}

export function useThreads(includeNotices = false) {
  const account = useChatAccount();
  return useQuery({
    queryKey: includeNotices ? noticeThreadsKey(account) : threadsKey(account), enabled: Boolean(account),
    queryFn: () => apiFetch<ChatThread[]>(includeNotices ? "/chat/threads?include_notices=true" : "/chat/threads"),
    refetchInterval: 20_000,
  });
}

export function useChatMessages(threadId: string | null, includeNotices = false, poll = true) {
  const account = useChatAccount();
  const key = messagesKey(account, threadId ?? undefined);
  return useInfiniteQuery({
    queryKey: includeNotices ? [...key, "notices"] : key, enabled: Boolean(account && threadId),
    initialPageParam: null as number | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      if (pageParam !== null) params.set("before", String(pageParam));
      if (includeNotices) params.set("include_notices", "true");
      return apiFetch<MessagePage>(`/chat/threads/${threadId}/messages${params.size ? `?${params}` : ""}`);
    },
    getNextPageParam: (page) => page.before,
    refetchInterval: (query) => {
      if (!poll) return false;
      return query.state.data?.pages[0]?.entries.some((entry) => entry.status === "queued" || entry.status === "running")
        ? 2_500 : 20_000;
    },
  });
}

/** Tracks live WS tool-step progress and streamed tokens per in-flight entry in a thread. */
export function useLiveChatProgress(threadId: string | null): Record<string, LiveTurnProgress> {
  const [byEntry, setByEntry] = useState<Record<string, LiveTurnProgress>>({});
  useEffect(() => {
    setByEntry({});
  }, [threadId]);

  useLiveEvents(["chat_progress"], ({ data }) => {
    if (!threadId || data.thread_id !== threadId) return;
    const entryId = data.entry_id;
    if (data.phase === "done") {
      setTimeout(() => {
        setByEntry((prev) => {
          if (!(entryId in prev)) return prev;
          const next = { ...prev };
          delete next[entryId];
          return next;
        });
      }, 3_000);
      return;
    }
    setByEntry((prev) => {
      const cur = prev[entryId] ?? { steps: [], streamText: "" };
      if (data.phase === "tool_start" && data.tool) {
        const label = data.label ?? data.tool;
        return {
          ...prev,
          [entryId]: { ...cur, steps: [...cur.steps, { tool: data.tool, label, done: false }] },
        };
      }
      if (data.phase === "tool_done" && data.tool) {
        const steps = [...cur.steps];
        for (let i = steps.length - 1; i >= 0; i--) {
          if (steps[i].tool === data.tool && !steps[i].done) {
            steps[i] = { ...steps[i], done: true };
            break;
          }
        }
        return { ...prev, [entryId]: { ...cur, steps } };
      }
      if (data.phase === "token_delta" && data.delta) {
        return { ...prev, [entryId]: { ...cur, streamText: cur.streamText + data.delta } };
      }
      return prev;
    });
  });

  return byEntry;
}

export function forgetThread(cache: QueryClient, account: string | null, id: string) {
  const queryKey = messagesKey(account, id);
  void cache.cancelQueries({ queryKey });
  // Removing an observed query recreates it before the chat panel unmounts.
  cache.setQueriesData<InfiniteData<MessagePage>>({ queryKey }, {
    pages: [{ before: null, entries: [] }], pageParams: [null],
  });
  cache.removeQueries({ queryKey, type: "inactive" });
}

export function useChatLiveUpdates() {
  const cache = useQueryClient();
  const account = useChatAccount();
  useLiveEvents(["chat_thread_changed"], ({ data }) => {
    void cache.invalidateQueries({ queryKey: threadsKey(account) });
    if (data.deleted) {
      cache.setQueriesData<ChatThread[]>({ queryKey: threadsKey(account) }, rows => rows?.filter(row => row.id !== data.thread_id));
      forgetThread(cache, account, data.thread_id);
      return;
    }
    void cache.invalidateQueries({ queryKey: messagesKey(account, data.thread_id) });
  });
  useLiveEvents(["chat_progress"], ({ data }) => {
    if (data.phase !== "done") return;
    void cache.invalidateQueries({ queryKey: messagesKey(account, data.thread_id) });
    void cache.invalidateQueries({ queryKey: threadsKey(account) });
  });
  useLiveEvents(["chat_proposal_changed"], () => {
    void cache.invalidateQueries({ queryKey: messagesKey(account) });
    void cache.invalidateQueries({ queryKey: ["action-proposals"] });
  });
}

export function usePOChatNoticeUpdates(discoverOrderChats = false) {
  const cache = useQueryClient();
  const account = useChatAccount();
  const userId = useAuthStore((state) => state.user?.id);
  const refreshOrderChats = () => {
    void cache.invalidateQueries({
      queryKey: messagesKey(account),
      predicate: (query) => query.queryKey.at(-1) === "notices",
    });
  };
  useLiveEvents(["notification"], ({ data }) => {
    if (data.user_ids.length && !data.user_ids.includes(userId ?? "")) return;
    void cache.invalidateQueries({ queryKey: noticeThreadsKey(account) });
    refreshOrderChats();
  });
  useLiveEvents(["approval_created"], refreshOrderChats);
  useLiveEvents(["order_state_changed"], () => {
    if (discoverOrderChats) {
      // Intake can receive a notice before the order is identified and eligible for a PO chat.
      void cache.invalidateQueries({ queryKey: noticeThreadsKey(account) });
    }
    refreshOrderChats();
  });
}

export function useCreateThread(onOpen?: (thread: ChatThread, orderId?: string) => void) {
  const account = useChatAccount();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (orderId: string | undefined) =>
      apiFetch<ChatThread>("/chat/threads", { method: "POST", body: { order_id: orderId } }),
    onSuccess: (thread, orderId) => {
      const add = (known: ChatThread[] = []) =>
        [known.find((item) => item.id === thread.id) ?? thread, ...known.filter((item) => item.id !== thread.id)];
      cache.setQueryData(threadsKey(account), add);
      if (cache.getQueryState(noticeThreadsKey(account))) cache.setQueryData(noticeThreadsKey(account), add);
      void cache.invalidateQueries({ queryKey: threadsKey(account) });
      if (isCurrentChatAccount(account)) onOpen?.(thread, orderId);
    },
  });
}

export const threadUrl = (id: string) => `/agent-chat?thread=${encodeURIComponent(id)}`;
