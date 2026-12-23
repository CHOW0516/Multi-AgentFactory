import { lazy } from "react";
import type { PageRoute } from "../../shell/routes";
const TutorialsPage = lazy(() => import("./TutorialsPage").then((module) => ({ default: module.TutorialsPage })));

const route: PageRoute = {
  path: "/tutorials", label: "Tutorials", icon: "play", roles: [], order: 105, element: <TutorialsPage />,
};
export default route;
