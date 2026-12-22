// One order's progress as a row of steps, for lists where there is no room for the full stage strip.
import type { OrderState, StageKey, StageSummary } from "../api/types";

// Simulation is optional and most orders skip it, so it is not a step here.
// The final check and the delivery belong to the production stage; the order status tells them apart.
const STEPS: (StageKey | OrderState)[] = [
  "po_review", "designing", "materials", "schedule", "production", "FINAL_CHECK", "READY_TO_DELIVER",
];

export function StageTrack({ stage, status }: { stage: StageSummary; status: OrderState }) {
  const key = STEPS.includes(status) ? status : stage.current_stage === "simulation" ? "production" : stage.current_stage;
  const current = key ? STEPS.indexOf(key) : STEPS.length;
  return (
    <span className="stage-track" aria-hidden="true">
      {STEPS.map((step, index) => (
        <i key={step} data-stage-state={index < current ? "done" : index === current ? stage.state : "pending"} />
      ))}
    </span>
  );
}
