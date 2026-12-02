import type { OrderProgress, StageSummary } from "../../../api/types";
import cancelledNoHistory from "./cancelled_no_history.json";
import completed from "./completed.json";
import inProduction from "./in_production.json";
import planReviewWaiting from "./plan_review_waiting.json";
import recheckingBackground from "./rechecking_background.json";
import stockRestoredNoOptions from "./stock_restored_no_options.json";
import workerTimeout from "./worker_timeout.json";

export interface ProgressFixture {
  order_id: string;
  progress: OrderProgress;
  stage: StageSummary;
}

export const PROGRESS_FIXTURES = {
  plan_review_waiting: planReviewWaiting as ProgressFixture,
  stock_restored_no_options: stockRestoredNoOptions as ProgressFixture,
  rechecking_background: recheckingBackground as ProgressFixture,
  worker_timeout: workerTimeout as ProgressFixture,
  in_production: inProduction as ProgressFixture,
  completed: completed as ProgressFixture,
  cancelled_no_history: cancelledNoHistory as ProgressFixture,
} as const;

export type ProgressFixtureName = keyof typeof PROGRESS_FIXTURES;
