import { useState } from "react";
import type { FloorMachine, MachineStatus } from "../../api/types";
import { floorArt, kindFor } from "../../figures/floor-geometry";
import { useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";
import { floorProjection, initialView } from "./floor-camera";
import { statusNames } from "./model";

const cardArt = floorArt(floorProjection(initialView.azimuth, initialView.elevation));

function MachinePicture({ machineType }: { machineType: string }) {
  const kind = kindFor(machineType);
  const art = kind ? cardArt.machineArt[kind] : cardArt.genericMachineArt;
  return <svg className="machine-card-picture iso-svg p5-scene" viewBox="-52 -66 150 142" aria-hidden="true"
    dangerouslySetInnerHTML={{ __html: art.body }} />;
}

export function MachineCards({ machines, onInspect }: { machines: FloorMachine[]; onInspect: (id: string) => void }) {
  const t = useText();
  const [statusFilter, setStatusFilter] = useState<MachineStatus | null>(null);
  const [filter, setFilter] = useState("");
  const [showCameraHint, setShowCameraHint] = useState(false);
  const search = filter.trim().toLowerCase();
  const shown = machines.filter((machine) =>
    (!statusFilter || machine.status === statusFilter)
    && `${machine.code} ${machine.name} ${t(statusNames[machine.status])}`.toLowerCase().includes(search));
  const choices: [MachineStatus | null, string, number][] = [
    [null, "All", machines.length],
    ...(Object.entries(statusNames) as [MachineStatus, string][]).map(([status, name]): [MachineStatus, string, number] =>
      [status, name, machines.filter((machine) => machine.status === status).length]),
  ];

  return <section className="machine-deck" aria-label={t("Machines on the floor")}>
    <div className="machine-deck-tools">
      <button type="button" className="icon-button floor-panel floor-hint-toggle" aria-expanded={showCameraHint}
        aria-label={t("Camera controls help")} data-tooltip={t("Camera controls")} onClick={() => setShowCameraHint((open) => !open)}>
        <Icon name="help" size={16} />
      </button>
      {showCameraHint && <p className="machine-deck-hint floor-panel">
        <span className="floor-pointer-hint">{t("Drag to orbit")} · {t("Right-drag to pan")} · {t("Scroll to zoom")}</span>
        <span className="floor-touch-hint">{t("Drag to orbit")} · {t("Pinch to zoom")}</span>
      </p>}
      <label className="floor-search floor-panel">
        <Icon name="search" size={14} /><span className="sr-only">{t("Find a machine")}</span>
        <input type="search" value={filter} placeholder={t("Find a machine")} onChange={(event) => setFilter(event.target.value)} />
      </label>
      <div className="machine-filters floor-panel" role="group" aria-label={t("Filter machines by status")}>
        {choices.map(([status, name, count]) => <button key={name} type="button" className="floor-legend-chip"
          aria-pressed={statusFilter === status} onClick={() => setStatusFilter(status)}>{t(name)} <span>({count})</span></button>)}
      </div>
    </div>
    <ul className="machine-cards">
      {shown.map((machine) => <li key={machine.id}>
        <button type="button" className="machine-card floor-panel" onClick={() => onInspect(machine.id)}>
          <span className="machine-card-top">
            <span className="floor-status" data-status={machine.status}><i />{t(statusNames[machine.status])}</span>
            {machine.telemetry?.source === "plc" && machine.telemetry.state !== "none" && (
              <span className="floor-plc-pill" data-plc-state={machine.telemetry.state}>
                {machine.telemetry.state === "live" ? "PLC" : machine.telemetry.state === "stale" ? t("Stale") : t("Offline")}
              </span>
            )}
            <span className="machine-card-code">{machine.code}</span>
          </span>
          <strong>{machine.name}</strong>
          <small>{machine.current_order_number ?? t("No current order")}</small>
          <small className="machine-card-count">{machine.part_count} {t("parts")}</small>
          <MachinePicture machineType={machine.machine_type} />
        </button>
      </li>)}
      {shown.length === 0 && <li className="machine-cards-empty floor-panel">{t("No matching machines.")}</li>}
    </ul>
  </section>;
}
