// The factory behind an order: every step has a real place in it, and the camera travels there.
import "../factory-floor/factory-floor.css";
import "./order-place.css";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { FloorMachine, FloorOut, OrderDetail, OrderProgress, StageKey } from "../../api/types";
import { FloorScene, type ScenePlace } from "../factory-floor/FloorScene";
import { floorCentre } from "../factory-floor/floor-camera";
import { floorKey } from "../factory-floor/model";
import { useText } from "../../i18n/locale";
import { useThemeStore } from "../../theme/theme-store";
import { STAGE_KEYS, defaultSelectedStage } from "./OrderProgress";

const beside: [number, number] = [-285, -45];
const ignore = () => undefined;

function centreOf(floor: FloorOut, kind: string, fallback: [number, number, number]): [number, number, number] {
  const item = floor.layout?.decor.find((entry) => entry.kind === kind);
  if (!floor.layout || !item) return fallback;
  return [floor.layout.origin_x + (item.x + item.width / 2) * 10, floor.layout.origin_y + (item.y + item.height / 2) * 10, fallback[2]];
}

export function placeFor(stage: StageKey, floor: FloorOut, machine: FloorMachine | undefined): ScenePlace {
  switch (stage) {
    case "po_review": return { point: centreOf(floor, "office", [113, 556, 42]), zoom: 2.1, offset: beside, label: "Office" };
    case "designing": return { point: centreOf(floor, "office", [113, 556, 42]), zoom: 2.7, offset: beside, label: "Office" };
    case "materials": return { point: centreOf(floor, "rack", [95, 189, 62]), zoom: 2.2, offset: beside, label: "Material store" };
    case "production": if (machine) {
      return { point: [machine.floor_x + 48, machine.floor_y + 34, 78], zoom: 2.3, offset: beside, label: machine.name };
    }
  }
  return { point: floorCentre, zoom: 1.08, offset: [-215, -40], label: null };
}

export function OrderPlace({ order, progress }: { order: OrderDetail; progress: OrderProgress }) {
  const t = useText();
  // Drawing the factory takes a moment, so it waits until the page has finished opening.
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setOpened(true), 500);
    return () => window.clearTimeout(timer);
  }, []);
  const theme = useThemeStore((state) => state.theme);
  const [searchParams] = useSearchParams();
  const floor = useQuery({ queryKey: floorKey, queryFn: ({ signal }) => apiFetch<FloorOut>("/floor", { signal }), retry: false });
  const requested = STAGE_KEYS.find((key) => key === searchParams.get("stage"));
  const stage = requested ?? defaultSelectedStage(progress);
  const machine = floor.data?.machines.find((entry) => entry.current_order_number === order.order_number);
  const place = floor.data && placeFor(stage, floor.data, machine);

  return (
    <div className="order-place floor-workspace p5-page iso" data-theme={theme}>
      {opened && floor.data && place ? <FloorScene machines={floor.data.machines} approvals={floor.data.pending_approvals} active={null}
        onInspect={ignore} onHover={ignore} arrival={null} layout={floor.data.layout} place={{ ...place, label: place.label && t(place.label) }} /> : null}
    </div>
  );
}
