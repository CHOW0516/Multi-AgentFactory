import { useEffect } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { useChatPanel } from "../../components/chat-store";

export function AgentChatPage() {
  const [params] = useSearchParams();
  const threadId = params.get("thread");

  useEffect(() => {
    const panel = useChatPanel.getState();
    if (threadId) panel.selectThread(threadId);
    panel.openChat();
  }, [threadId]);

  return <Navigate to="/" replace />;
}
