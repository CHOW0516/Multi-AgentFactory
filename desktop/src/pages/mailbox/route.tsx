import { lazy } from "react";
import type { PageRoute } from "../../shell/routes";
const MailboxPage = lazy(() => import("./MailboxPage").then((module) => ({ default: module.MailboxPage })));

const route: PageRoute = {
  path: "/mailbox", label: "Mail", icon: "mail", roles: ["manager", "sales"], order: 32, element: <MailboxPage />,
};
export default route;
