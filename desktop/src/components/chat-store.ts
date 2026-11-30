import { create } from "zustand";
import { useAuthStore } from "../shell/auth-store";

interface ChatPanelState {
  open: boolean;
  orderId: string | null;
  threadId: string | null;
  openChat(order?: { id: string }): void;
  closeChat(): void;
  selectThread(threadId: string): void;
}

export const useChatPanel = create<ChatPanelState>((set) => ({
  open: false,
  orderId: null,
  threadId: null,
  openChat(order) {
    set(order ? { open: true, orderId: order.id } : { open: true });
  },
  closeChat() {
    set({ open: false, orderId: null });
  },
  selectThread(threadId) {
    set({ threadId, orderId: null });
  },
}));

useAuthStore.subscribe(({ user }, previous) => {
  if (user?.id !== previous.user?.id || user?.role !== previous.user?.role) {
    useChatPanel.setState({ open: false, orderId: null, threadId: null });
  }
});
