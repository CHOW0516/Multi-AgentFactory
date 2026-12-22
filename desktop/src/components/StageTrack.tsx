// One order's progress as a row of steps, for lists where there is no room for the full stage strip.
import type { OrderState, StageKey, StageSummary } from "../api/types";

// Simulation is optional and most orders skip it, so it is not a step here.
// The final check and the delivery belong to the production stage; the order status tells them apart.
const STEPS: (StageKey | OrderState)[] = [
  "po_review", "designing", "materials", "schedule", "production", "FINAL_CHECK", "READY_TO_DELIVER",
];

export const STAGE_STEP_COUNT = STEPS.length;

function stepIndex(stage: StageSummary, status: OrderState): number {
  const key = STEPS.includes(status) ? status : stage.current_stage === "simulation" ? "production" : stage.current_stage;
  return key ? STEPS.indexOf(key) : STEPS.length;
}

/** The step an order is at now, counted from 1. */
export function stageStep(stage: StageSummary, status: OrderState): number {
  return Math.min(stepIndex(stage, status) + 1, STEPS.length);
}

export function StageTrack({ stage, status }: { stage: StageSummary; status: OrderState }) {
  const current = stepIndex(stage, status);
  return (
    <span className="stage-track" aria-hidden="true">
      {STEPS.map((step, index) => (
        <i key={step} data-stage-state={index < current ? "done" : index === current ? stage.state : "pending"} />
      ))}
    </span>
  );
}
