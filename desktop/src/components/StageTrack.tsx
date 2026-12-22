// One order's progress as a row of steps, for lists where there is no room for the full stage strip.
import type { StageKey, StageSummary } from "../api/types";

const STEPS: StageKey[] = ["po_review", "designing", "materials", "schedule", "production", "final_check", "delivery"];

export function StageTrack({ stage }: { stage: StageSummary }) {
  const current = stage.current_stage ? STEPS.indexOf(stage.current_stage) : STEPS.length;
  return (
    <span className="stage-track" aria-hidden="true">
      {STEPS.map((step, index) => (
        <i key={step} data-stage-state={index < current ? "done" : index === current ? stage.state : "pending"} />
      ))}
    </span>
  );
}
