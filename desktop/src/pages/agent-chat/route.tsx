import { lazy } from "react";
import type { PageRoute } from "../../shell/routes";

const AgentChatPage = lazy(() => import("./AgentChatPage").then(({ AgentChatPage }) => ({ default: AgentChatPage })));

const route: PageRoute = {
  path: "/agent-chat",
  label: "Agent Chat",
  icon: "chat",
  roles: [],
  order: 95,
  showInSidebar: false,
  element: <AgentChatPage />,
};

export default route;
