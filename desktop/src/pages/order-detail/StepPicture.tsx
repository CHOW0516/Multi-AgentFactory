// The big 3D object beside a step's decision, with the order's own data printed on it.
import type { StageKey } from "../../api/types";
import { useText } from "../../i18n/locale";
import { SolidPicture } from "../../solid/SolidPicture";
import type { OrderFacts } from "../../solid/step-objects";
import { STAGE_LABELS } from "./OrderProgress";

export function StepPicture({ stage, facts }: { stage: Exclude<StageKey, "designing">; facts: OrderFacts }) {
  const t = useText();
  return (
    <SolidPicture label={t("{stage} in 3D", { stage: t(STAGE_LABELS[stage]) })} contents={`${stage} ${JSON.stringify(facts)}`}
      build={() => import("../../solid/step-objects").then(({ stepObject }) => stepObject(stage, facts))} />
  );
}
