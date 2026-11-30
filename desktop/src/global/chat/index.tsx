// Top-bar chat button plus the slide-out orchestrator chat panel.
import { useChatPanel } from "../../components/chat-store";
import "../../components/components.css";
import { Icon } from "../../shell/icons";
import { ChatPanel } from "./ChatPanel";
import { useText } from "../../i18n/locale";
import { useAuthStore } from "../../shell/auth-store";
import { useFactoryPreferences, usePreferences } from "../../i18n/preferences";

export default function ChatGlobal() {
  const { open, openChat, closeChat } = useChatPanel();
  const userId = useAuthStore((state) => state.user?.id);
  const language = usePreferences().data?.chat_language;
  const actions = useFactoryPreferences().data?.chat_actions_enabled ?? false;
  const t = useText();
  return (
    <>
      <button type="button" className="icon-button" aria-label={t(open ? "Close chat" : "Ask the orchestrator")} aria-expanded={open}
        onClick={() => (open ? closeChat() : openChat())}>
        <Icon name="chat" />
      </button>
      <ChatPanel key={userId} replyLanguage={language} actionsEnabled={actions} />
    </>
  );
}
