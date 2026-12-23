import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../../api/client";
import type { FloorOut } from "../../api/types";
import { stateLabel } from "../../components/format";
import { QueryState } from "../../components/QueryState";
import { useCan } from "../../components/roles";
import { useText } from "../../i18n/locale";
import { SolidPicture } from "../../solid/SolidPicture";

export function FactoryEngine() {
  const t = useText();
  const canFloor = useCan("floor.view");
  const query = useQuery({ queryKey: ["floor"], enabled: canFloor, refetchInterval: 30_000, queryFn: () => apiFetch<FloorOut>("/floor") });
  if (!canFloor) return null;
  return (
    <section className="card factory-engine" aria-labelledby="factory-engine-heading" data-testid="factory-engine">
      <QueryState query={query}>
        {({ machines }) => {
          const cylinders = machines.map((machine) => ({
            code: machine.code, status: machine.status, label: t(stateLabel(machine.status)),
          }));
          const running = cylinders.filter((cylinder) => cylinder.status === "running").length;
          return <>
            <header>
              <div>
                <h2 id="factory-engine-heading">{t("Factory engine")}</h2>
                <p>{t("One cylinder for each machine. It breathes while the machine runs.")}</p>
              </div>
              <p className="engine-count"><strong>{running}</strong> / {t("{count} running", { count: machines.length })}</p>
            </header>
            {machines.length ? (
              <SolidPicture label={cylinders.map(({ code, label }) => `${code}: ${label}`).join(", ")} contents={JSON.stringify(cylinders)}
                build={() => import("../../solid/breathing-engine").then(({ breathingEngine }) => breathingEngine(cylinders))} />
            ) : <p className="empty-state">{t("No machines configured yet.")}</p>}
          </>;
        }}
      </QueryState>
    </section>
  );
}
