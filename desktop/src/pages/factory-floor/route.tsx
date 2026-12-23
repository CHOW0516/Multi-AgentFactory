import { lazy, Suspense } from "react";
import { USE_MOCKS } from "../../api/client";
import { SceneSkeleton } from "../../components/SceneSkeleton";
import type { PageRoute } from "../../shell/routes";
import { installFloorMocks } from "./mocks";
const FactoryFloor = lazy(() => import("./FactoryFloor").then((module) => ({ default: module.FactoryFloor })));

if (USE_MOCKS) installFloorMocks();

export default {
  path: "/", label: "Factory floor", icon: "factory", roles: [], order: 10, 
  element: <Suspense fallback={<div className="scene-loading"><SceneSkeleton /></div>}><FactoryFloor /></Suspense>,
} satisfies PageRoute;
