import { useEffect } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { useChatPanel } from "../../components/chat-store";

export function AgentChatPage() {
  const [params] = useSearchParams();
  const threadId = params.get("thread");
  const orderId = params.get("order");
  const action = params.get("action");

  useEffect(() => {
    const panel = useChatPanel.getState();
    if (orderId) {
      panel.openChat({ id: orderId });
    } else if (action === "summarize-emails") {
      panel.requestPrompt("Summarize my recent important emails");
    } else {
      if (threadId) panel.selectThread(threadId);
      panel.openChat();
    }
  }, [action, orderId, threadId]);

  return <Navigate to="/" replace />;
}
