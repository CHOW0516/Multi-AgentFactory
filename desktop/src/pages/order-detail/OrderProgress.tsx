import "./order-progress.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type {
  ActionOut, ApprovalPack, BlockerOut, OrderDetail, OrderProgress as OrderProgressModel, StageKey, StageOut, StageState,
  TimelineEntry,
} from "../../api/types";
import { AgentBadge } from "../../components/AgentBadge";
import { useChatPanel } from "../../components/chat-store";
import { Dialog } from "../../components/Dialog";
import { formatDate, formatDateTime, nameLabel } from "../../components/format";
import { errorText, serverText } from "../../components/server-text";
import { useText } from "../../i18n/locale";
import { DuplicateWarning } from "../approval-detail/ApprovalPackView";
import { Timeline } from "./Timeline";
import { DesignReview, NoDesign } from "./DesignReview";
import { Icon } from "../../shell/icons";
import { MaterialSummary } from "./MaterialSummary";
import { ProductionCounts, stepCounts } from "./ProductionCounts";
import type { ShownDrawing } from "./po-sheet";
import { StepSide, useStepPicturesReady, type SideView, type StepFacts } from "./StepSide";
import { moveCards } from "./step-move";

export const STAGE_KEYS: StageKey[] = ["po_review", "designing", "materials", "schedule", "production"];

export const STAGE_LABELS: Record<StageKey, string> = {
  po_review: "PO review",
  designing: "Designing (DFM)",
  materials: "Materials",
  schedule: "Schedule",
  production: "Production",
};

const STAGE_ICONS: Record<StageKey, string> = {
  po_review: "orders", designing: "quality", materials: "materials", schedule: "schedule", production: "factory",
};

export const STAGE_STATE_LABELS: Record<StageState, string> = {
  pending: "Pending",
  active: "In progress",
  done: "Done",
  waiting: "Needs a person",
  blocked: "Blocked",
  failed: "Failed",
  not_required: "Not needed",
};

function stageStateLabel(stage: StageOut): string {
  return stage.state === "not_required" && stage.summary ? stage.summary : STAGE_STATE_LABELS[stage.state];
}

const OUTCOME_LABELS: Record<NonNullable<OrderProgressModel["outcome"]>, string> = {
  completed: "Completed",
  cancelled: "Cancelled",
  rejected: "Rejected",
  declined: "Declined",
  failed: "Failed",
  not_po: "Not a purchase order",
};

function isStageKey(value: string | null): value is StageKey {
  return value !== null && (STAGE_KEYS as string[]).includes(value);
}

export function defaultSelectedStage(progress: OrderProgressModel): StageKey {
  if (progress.current_stage) return progress.current_stage;
  const attention = progress.stages.find((stage) =>
    stage.state === "waiting" || stage.state === "failed" || stage.state === "blocked",
  );
  if (attention) return attention.key;
  const lastDone = [...progress.stages].reverse().find((stage) => stage.state === "done");
  return lastDone?.key ?? progress.stages[0]?.key ?? "po_review";
}

function defaultStageExplanation(stage: StageOut, historyAvailable: boolean, t: (k: string) => string): string {
  if (stage.summary) return serverText(stage.summary);
  if (stage.state === "not_required") return t("Not needed");
  if (stage.state === "pending") return historyAvailable ? t("Not started yet.") : t("No recorded history for this stage.");
  if (stage.state === "done") return t("Completed.");
  if (stage.state === "active") return t("In progress.");
  if (stage.state === "waiting") return t("Waiting for a person.");
  if (stage.state === "blocked") return t("Blocked.");
  return t("Failed.");
}

export function describeEvidence(
  evidence: Record<string, unknown>,
  t: (key: string, values?: Record<string, string | number>) => string,
): { readable: string[]; raw: [string, unknown][] } {
  const readable: string[] = [];
  const raw: [string, unknown][] = [];
  const handled = new Set<string>();

  if (typeof evidence.options === "number") {
    handled.add("options");
    readable.push(
      evidence.options === 1
        ? t("1 plan option")
        : t("{count} plan options", { count: evidence.options }),
    );
  }
  if (typeof evidence.material === "string" && evidence.material) {
    handled.add("material");
    if (evidence.short !== undefined && evidence.short !== null) {
      handled.add("short");
      handled.add("unit");
      const unit = typeof evidence.unit === "string" && evidence.unit ? ` ${evidence.unit}` : "";
      readable.push(`${evidence.material}: ${t("short")} ${String(evidence.short)}${unit}`);
    } else {
      readable.push(t("Material {code}", { code: evidence.material }));
    }
  }
  if (Array.isArray(evidence.materials) && evidence.materials.length > 0) {
    handled.add("materials");
    readable.push(t("Materials: {list}", { list: evidence.materials.map(String).join(", ") }));
  }
  if (typeof evidence.counted_at === "string" && evidence.counted_at) {
    handled.add("counted_at");
    readable.push(t("Counted {time}", { time: formatDateTime(evidence.counted_at) }));
  }
  if (evidence.needed !== undefined && evidence.held !== undefined) {
    handled.add("needed");
    handled.add("held");
    readable.push(t("Held {held} of {needed} needed", { held: String(evidence.held), needed: String(evidence.needed) }));
  }
  if (typeof evidence.flagged === "number") {
    handled.add("flagged");
    readable.push(
      evidence.flagged === 1
        ? t("1 field flagged")
        : t("{count} fields flagged", { count: evidence.flagged }),
    );
  }
  if (typeof evidence.failed_task === "string" && evidence.failed_task) {
    handled.add("failed_task");
    readable.push(t("Failed step: {step}", { step: nameLabel(evidence.failed_task) }));
  }

  for (const [key, value] of Object.entries(evidence)) {
    if (handled.has(key) || value === null || value === undefined || value === "") continue;
    raw.push([key, value]);
  }
  return { readable, raw };
}

function actionPayload(action: ActionOut, reason?: string): Record<string, unknown> | undefined {
  const base = action.body ? { ...action.body } : {};
  if (reason !== undefined) {
    if (action.path.endsWith("/cancel")) base.reason = reason;
    else base.comment = reason;
  }
  return Object.keys(base).length > 0 ? base : undefined;
}

function useNarrowViewport(): boolean {
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && Boolean(window.matchMedia?.("(max-width: 760px)")?.matches),
  );
  useEffect(() => {
    const query = window.matchMedia?.("(max-width: 760px)");
    if (!query) return;
    const sync = () => setNarrow(query.matches);
    sync();
    query.addEventListener?.("change", sync);
    return () => query.removeEventListener?.("change", sync);
  }, []);
  return narrow;
}

/** The plan can be approved from here without opening the review, so the duplicate warning shows here too. */
function ApprovalWarning({ approvalId }: { approvalId: string }) {
  const packQuery = useQuery({
    queryKey: ["approvals", "pack", approvalId],
    queryFn: () => apiFetch<ApprovalPack>(`/approvals/${approvalId}`),
    retry: false,
  });
  return <DuplicateWarning orders={packQuery.data?.duplicate_orders} />;
}

export function OrderProgress({
  order,
  progress,
  timeline,
  onOpenPlanReview,
  onReviewFields,
  onReviewReply,
  scheduleExtra,
  facts,
  poPath,
  notice,
  stageContent,
  renderDetails,
  passingSteps = [],
}: {
  order: OrderDetail;
  progress: OrderProgressModel;
  timeline: TimelineEntry[];
  onOpenPlanReview?: (approvalId: string) => void;
  onReviewFields?: () => void;
  onReviewReply?: () => void;
  /** Full-width plan review under the step. */
  scheduleExtra?: ReactNode;
  /** What the pictures beside the steps show. */
  facts?: StepFacts;
  poPath?: string | null;
  /** Shown under the step line, so the line itself keeps its place. */
  notice?: ReactNode;
  /** What belongs to one step only, shown inside its card. */
  stageContent?: Partial<Record<StageKey, ReactNode>>;
  /** The rest of the order under the step. Without it, only the history shows there. */
  renderDetails?: (stage: StageKey, history: ReactNode) => ReactNode;
  /** The steps the order went past, while the page moves on with it. */
  passingSteps?: StageKey[];
}) {
  const t = useText();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const openChat = useChatPanel((state) => state.openChat);
  const [searchParams, setSearchParams] = useSearchParams();
  const isNarrow = useNarrowViewport();

  const urlStage = searchParams.get("stage");
  const initialStage = isStageKey(urlStage) ? urlStage : defaultSelectedStage(progress);
  const [selected, setSelected] = useState<StageKey>(initialStage);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [reasonAction, setReasonAction] = useState<ActionOut | null>(null);
  const [reasonText, setReasonText] = useState("");
  const tabRefs = useRef<Partial<Record<StageKey, HTMLButtonElement | null>>>({});
  const previousCurrentStage = useRef(progress.current_stage);
  const panelRef = useRef<HTMLDivElement>(null);
  const [passing, setPassing] = useState<StageKey[]>([]); // the steps in between, while the cards slide
  const shownStage = useRef(selected);
  const stripRef = useRef<HTMLDivElement>(null);
  const [sideView, setSideView] = useState<SideView>("picture");
  const [drawing, setDrawing] = useState<ShownDrawing | null>(null);
  useStepPicturesReady(facts);

  // The steps stand side by side: the next one turns in from the right, an earlier one from the left.
  useLayoutEffect(() => {
    if (shownStage.current === selected) return;
    const order = progress.stages.map((stage) => stage.key);
    const side = order.indexOf(selected) > order.indexOf(shownStage.current) ? 1 : -1;
    shownStage.current = selected;
    // Scrolled down, the line stands at the top of the window. It stays there, and the new step begins right under it.
    const strip = stripRef.current;
    const step = strip?.parentElement?.querySelector(".order-step");
    if (strip && step && step.getBoundingClientRect().top < strip.getBoundingClientRect().bottom) step.scrollIntoView?.({ block: "start" });
    if (document.documentElement.dataset.stepMove || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    panelRef.current?.animate?.(
      [{ opacity: 0, transform: `perspective(1200px) translateX(${side * 70}px) rotateY(${side * 9}deg)` }, { opacity: 1, transform: "perspective(1200px)" }],
      { duration: 420, easing: "cubic-bezier(0.22, 0.9, 0.28, 1)" });
  }, [selected, progress.stages]);

  // Sync if URL ?stage= changes externally (e.g. redirect or notification click). Only when the URL itself changes:
  // after a press it follows a moment later, and its old value must not bring the old step back.
  useEffect(() => {
    if (isStageKey(urlStage)) setSelected(urlStage);
  }, [urlStage]);

  useEffect(() => {
    const next = progress.current_stage;
    // Someone watching the current step moves on with the order. Someone reading another step is left alone.
    if (next && previousCurrentStage.current === selected && STAGE_KEYS.indexOf(next) > STAGE_KEYS.indexOf(selected)) {
      setSelected(next);
      setSearchParams((params) => {
        const changed = new URLSearchParams(params);
        changed.set("stage", next);
        return changed;
      }, { replace: true });
    }
    previousCurrentStage.current = next;
  }, [progress.current_stage, selected, setSearchParams]);

  // Track real per-stage state transitions for subtle motion (never on mount or unchanged poll)
  const prevStatesRef = useRef<Partial<Record<StageKey, StageState>> | null>(null);
  const [changedStages, setChangedStages] = useState<StageKey[]>([]);
  useEffect(() => {
    const currentMap: Partial<Record<StageKey, StageState>> = {};
    for (const stage of progress.stages) currentMap[stage.key] = stage.state;
    if (prevStatesRef.current) {
      const changed = progress.stages
        .filter((stage) => prevStatesRef.current?.[stage.key] && prevStatesRef.current[stage.key] !== stage.state)
        .map((stage) => stage.key);
      if (changed.length > 0) {
        setChangedStages(changed);
        const timer = window.setTimeout(() => setChangedStages([]), 750);
        prevStatesRef.current = currentMap;
        return () => window.clearTimeout(timer);
      }
    }
    prevStatesRef.current = currentMap;
  }, [progress.stages]);

  // Polite live announcement ONLY when current_stage, its state, or outcome changes (never on mount or unchanged poll)
  const currentStageObj = progress.stages.find((stage) => stage.key === progress.current_stage) ?? null;
  const statusSignature = `${progress.current_stage ?? "none"}:${currentStageObj?.state ?? "none"}:${progress.outcome ?? "none"}`;
  const prevSignatureRef = useRef<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    if (prevSignatureRef.current !== null && prevSignatureRef.current !== statusSignature) {
      if (progress.outcome) {
        setAnnouncement(t("Order status updated: {outcome}.", { outcome: t(OUTCOME_LABELS[progress.outcome]) }));
      } else if (currentStageObj) {
        setAnnouncement(t("Order stage updated: {stage} is now {state}.", {
          stage: t(STAGE_LABELS[currentStageObj.key]),
          state: t(STAGE_STATE_LABELS[currentStageObj.state]),
        }));
      }
    }
    prevSignatureRef.current = statusSignature;
  }, [currentStageObj, progress.outcome, statusSignature, t]);

  const runAction = useMutation({
    mutationFn: ({ action, reason }: { action: ActionOut; reason?: string }) =>
      apiFetch(action.path, { method: action.method, body: actionPayload(action, reason) }),
    onSuccess: () => {
      setReasonAction(null);
      setReasonText("");
      void queryClient.invalidateQueries({ queryKey: ["orders", order.id] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      void queryClient.invalidateQueries({ queryKey: ["approvals"] });
      void queryClient.invalidateQueries({ queryKey: ["attention"] });
    },
  });

  function selectStage(key: StageKey) {
    setSelected(key);
    const next = new URLSearchParams(searchParams);
    next.set("stage", key);
    setSearchParams(next, { replace: true });
  }

  /** A pressed step slides in as a card, from the side where it stands on the line. */
  function slideTo(key: StageKey) {
    const [from, to] = [selected, key].map((stage) => progress.stages.findIndex((entry) => entry.key === stage));
    const slides = from !== to && moveCards(to < from ? "back" : "forward", () => {
      setPassing(progress.stages.slice(Math.min(from, to) + 1, Math.max(from, to)).map((stage) => stage.key));
      selectStage(key);
    }, () => setPassing([]), Math.abs(to - from));
    if (!slides) selectStage(key);
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const stages = progress.stages;
    if (!stages.length) return;
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (index + 1) % stages.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (index - 1 + stages.length) % stages.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = stages.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const targetKey = stages[nextIndex].key;
    selectStage(targetKey);
    tabRefs.current[targetKey]?.focus();
  }

  function triggerAction(action: ActionOut) {
    if (action.code === "open_plan_review" && action.approval_id && onOpenPlanReview) {
      if (selected !== "schedule") selectStage("schedule");
      onOpenPlanReview(action.approval_id);
      return;
    }
    if (action.code === "send_reply" || action.code === "mark_reply_sent") {
      onReviewReply?.();
      return;
    }
    if (action.code === "review_fields" && onReviewFields) {
      setSideView("po");
      onReviewFields();
      return;
    }
    if (action.code === "ask_question") {
      openChat({ id: order.id });
      return;
    }
    if (action.method === "GET" && action.link) {
      navigate(action.link);
      return;
    }
    if (action.needs_reason) {
      runAction.reset();
      setReasonText("");
      setReasonAction(action);
      return;
    }
    runAction.mutate({ action });
  }

  const inspected = progress.stages.find((stage) => stage.key === selected) ?? progress.stages[0];
  const stageBlockers: BlockerOut[] = progress.blockers.filter((blocker) => blocker.stage === inspected.key);
  const otherBlockers: BlockerOut[] = progress.blockers.filter((blocker) => blocker.stage !== inspected.key);
  const stageActions: ActionOut[] = progress.actions.filter((action) => action.stage === inspected.key);
  const approveAction = stageActions.find((action) => action.code === "approve_plan");
  const otherActionStages = [...new Set(
    progress.actions.filter((action) => action.stage !== inspected.key).map((action) => action.stage),
  )];
  const showTask = Boolean(progress.task && inspected.key !== "designing"
    && (inspected.key === progress.current_stage || progress.task.agent === inspected.agent));
  // A running step has a task; it is overdue when the agent stopped answering, so it must not look busy.
  const agentWorking = Boolean(progress.task && !progress.task.overdue);
  const stageTimelineCount = timeline.filter((entry) => entry.stage === inspected.key).length;
  const showPersonHint = inspected.state !== "waiting" && stageBlockers.some((blocker) => blocker.owner === "person");

  const counts = inspected.key === "production" ? stepCounts(inspected.summary) : null;
  const history = (
    <>
      <div className="stage-history-head">
        <h4>{showAllHistory ? t("All activity") : t("{stage} history", { stage: t(STAGE_LABELS[inspected.key]) })}</h4>
        <div className="stage-history-toggle" role="group" aria-label={t("History filter")}>
          <button
            type="button"
            aria-pressed={!showAllHistory}
            onClick={() => setShowAllHistory(false)}
          >
            {t(STAGE_LABELS[inspected.key])} ({stageTimelineCount})
          </button>
          <button
            type="button"
            aria-pressed={showAllHistory}
            onClick={() => setShowAllHistory(true)}
          >
            {t("All activity")} ({timeline.length})
          </button>
        </div>
      </div>
      <Timeline
        entries={timeline}
        stageFilter={showAllHistory ? null : inspected.key}
        historyAvailable={progress.history_available}
      />
    </>
  );

  const showDesign = inspected.key === "designing"
    && (inspected.state !== "not_required" || inspected.summary === "Existing design reused.");
  const stageHeading = (
    <>
      <div className="stage-panel-head">
        <div>
          <div className="stage-panel-title">
            <h2>{t(STAGE_LABELS[inspected.key])}</h2>
            <span className="stage-state-pill" data-stage-state={inspected.state}>{t(STAGE_STATE_LABELS[inspected.state])}</span>
            {progress.outcome ? (
              <span className={`badge ${progress.outcome === "completed" ? "badge-done" : "badge-problem"}`}
                data-testid="order-progress-outcome">{t(OUTCOME_LABELS[progress.outcome])}</span>
            ) : null}
          </div>
          <div className="stage-panel-meta">
            <span>
              {t("Responsible")}: <AgentBadge agent={inspected.agent} />
              {showPersonHint ? <> · <strong>{t("Needs a person")}</strong></> : null}
            </span>
            {inspected.updated_at ? (
              <span>{t("Updated")} {formatDateTime(inspected.updated_at)}</span>
            ) : null}
            {inspected.visits > 1 ? (
              <span>{t("Visited {count} times", { count: inspected.visits })}</span>
            ) : null}
            <span className="order-progress-freshness" data-testid="order-progress-freshness">
              {t("Data as of")} {formatDateTime(progress.data_as_of)}
            </span>
          </div>
        </div>
      </div>
      {!counts && !(inspected.key === "designing" && order.status === "DESIGNING")
        && !(inspected.key === "materials" && inspected.state === "done") && (
        <p className="stage-panel-summary">{defaultStageExplanation(inspected, progress.history_available, t)}</p>
      )}
    </>
  );

  return (
    <section className="order-progress" aria-label={t("Order progress")} data-testid="order-progress">
      <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="order-progress-live">
        {announcement}
      </div>

      <div
        ref={stripRef}
        className="stage-strip"
        role="tablist"
        aria-label={t("Order stages")}
        aria-orientation={isNarrow ? "vertical" : "horizontal"}
      >
        {progress.stages.map((stage, index) => {
          const isSelected = stage.key === inspected.key;
          const isCurrent = progress.current_stage === stage.key;
          const stateChanged = changedStages.includes(stage.key);
          return (
            <button
              key={stage.key}
              ref={(node) => { tabRefs.current[stage.key] = node; }}
              type="button"
              role="tab"
              id={`stage-tab-${stage.key}`}
              className="stage-tab"
              aria-selected={isSelected}
              aria-controls={`stage-panel-${stage.key}`}
              aria-current={isCurrent ? "step" : undefined}
              tabIndex={isSelected ? 0 : -1}
              data-stage-key={stage.key}
              data-stage-state={stage.state}
              data-state-changed={stateChanged ? "true" : undefined}
              data-agent-working={isCurrent && agentWorking ? "true" : undefined}
              data-testid={`stage-tab-${stage.key}`}
              onClick={() => slideTo(stage.key)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
            >
              <span className="stage-dot" aria-hidden="true" />
              <span className="stage-tab-name">{t(STAGE_LABELS[stage.key])}</span>
              <span className="stage-state-pill">
                {t(isCurrent && agentWorking ? "AI working" : stageStateLabel(stage))}
                {stage.state === "done" && stage.updated_at ? ` ${formatDate(stage.updated_at)}` : ""}
              </span>
            </button>
          );
        })}
      </div>

      {notice}

      {!progress.consistent ? (
        <div className="banner banner-warning" role="status" data-testid="order-progress-inconsistent">
          {t("Order status and workflow records do not match. Refresh or check with an administrator before acting.")}
        </div>
      ) : null}

      <div className="order-step">
        {progress.stages.filter((stage) => passing.includes(stage.key) || passingSteps.includes(stage.key)).map((stage) => {
          const place = Math.abs(progress.stages.indexOf(stage) - progress.stages.indexOf(inspected));
          return (
            <div key={stage.key} className="passing-step" aria-hidden="true"
              style={{ viewTransitionName: `step-passing-${place}` } as CSSProperties}>
              <StepSide stage={stage.key} order={order} facts={facts} poPath={poPath} />
              <div className="stage-panel" data-stage-state={stage.state}>
                <div className="stage-panel-title">
                  <h2>{t(STAGE_LABELS[stage.key])}</h2>
                  <span className="stage-state-pill" data-stage-state={stage.state}>{t(stageStateLabel(stage))}</span>
                </div>
                <p className="stage-panel-summary">{defaultStageExplanation(stage, progress.history_available, t)}</p>
              </div>
            </div>
          );
        })}
        <StepSide stage={inspected.key} order={order} facts={facts} poPath={poPath} drawing={drawing} view={sideView} onView={setSideView} />
        <div
          ref={panelRef}
          role="tabpanel"
          id={`stage-panel-${inspected.key}`}
          aria-labelledby={`stage-tab-${inspected.key}`}
          className="stage-panel"
          data-stage-state={inspected.state}
          data-testid="stage-panel"
        >
          {showDesign ? (
            <DesignReview orderId={order.id} lines={order.lines} active={order.status === "DESIGNING"}
              matches={progress.design_matches ?? []} selection={progress.design_selection} heading={stageHeading}
              onDrawing={setDrawing} onOpenFile={() => setSideView("drawing")} />
          ) : <>{stageHeading}{inspected.key === "designing" ? <NoDesign lines={order.lines} skipped={inspected.state === "not_required"} /> : null}</>}
          {counts ? <ProductionCounts counts={counts} /> : null}

          {inspected.key === "materials" && !["pending", "not_required"].includes(inspected.state) ? (
            <MaterialSummary orderId={order.id} />
          ) : null}

          {stageContent?.[inspected.key]}

          {showTask && progress.task ? (
            <div className="stage-task-box" data-overdue={progress.task.overdue || undefined} data-testid="stage-task">
              <div className="row">
                <strong>{t(progress.task.label)}</strong>
                <span className="badge badge-action">{t("Background step")}</span>
                {progress.task.overdue ? <span className="badge badge-problem">{t("Overdue")}</span> : null}
              </div>
              <div className="small muted">
                <AgentBadge agent={progress.task.agent} />
                {" · "}
                {t("Attempt {attempt} of {max}", { attempt: progress.task.attempt, max: progress.task.max_attempts })}
                {progress.task.deadline ? ` · ${t("Deadline")} ${formatDateTime(progress.task.deadline)}` : ""}
                {" · "}
                {t("No decision needed")}
              </div>
            </div>
          ) : null}

          {stageBlockers.length > 0 ? (
            <ul className="stage-blockers" aria-label={t("Blockers")}>
              {stageBlockers.map((blocker) => {
                const { readable, raw } = describeEvidence(blocker.evidence, t);
                return (
                  <li key={`${blocker.code}-${blocker.stage}`} className="stage-blocker" data-owner={blocker.owner} data-testid={`blocker-${blocker.code}`}>
                    <div className="stage-blocker-head">
                      <strong>{serverText(blocker.message)}</strong>
                      <span className={`badge ${blocker.owner === "person" ? "badge-action" : "badge-problem"}`}>
                        {t(blocker.owner === "person" ? "Owner: Person" : "Owner: System")}
                      </span>
                    </div>
                    {readable.length > 0 ? <span className="small muted">{readable.join(" · ")}</span> : null}
                    {raw.length > 0 ? (
                      <details className="timeline-details">
                        <summary className="small">{t("Details")}</summary>
                        <dl className="small muted" style={{ margin: "4px 0 0" }}>
                          {raw.map(([key, value]) => (
                            <div key={key} className="row" style={{ gap: "var(--space-2)" }}>
                              <dt>{key}:</dt>
                              <dd style={{ margin: 0 }}>{typeof value === "object" ? JSON.stringify(value) : String(value)}</dd>
                            </div>
                          ))}
                        </dl>
                      </details>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}

          {otherBlockers.length > 0 ? (
            <div className="stage-other-notice">
              <span>{t("Also noted on another stage:")}</span>
              {otherBlockers.map((blocker) => (
                <button
                  key={`${blocker.code}-${blocker.stage}`}
                  type="button"
                  className="stage-note"
                  data-owner={blocker.owner}
                  onClick={() => slideTo(blocker.stage)}
                >
                  <span className="stage-note-icon" aria-hidden="true"><Icon name={STAGE_ICONS[blocker.stage]} size={17} /></span>
                  <span>
                    <strong>{t(STAGE_LABELS[blocker.stage])}</strong>
                    <small>{serverText(blocker.message)}</small>
                  </span>
                  <Icon name="chevron-right" size={16} />
                </button>
              ))}
            </div>
          ) : null}

          <div className="stage-panel-foot">
            {approveAction?.approval_id ? <ApprovalWarning approvalId={approveAction.approval_id} /> : null}
            {stageActions.length > 0 ? (
              <div className="stage-actions" data-testid="stage-actions">
                {stageActions.map((action) => {
                  const primary = action.code === "approve_plan" || action.code === "open_plan_review"
                    || action.code === "release_intake" || action.code === "review_fields"
                    || action.code === "send_reply" || action.code === "customer_accepted" || action.code === "treat_as_po"
                    || action.code === "retry";
                  const danger = action.code === "cancel" || action.code === "decline";
                  return (
                    <button
                      key={`${action.code}-${action.path}`}
                      type="button"
                      className={`button${primary ? " button-primary" : danger ? " button-danger" : ""}`}
                      data-testid={`progress-action-${action.code}`}
                      data-guide={`action:${action.code}`}
                      disabled={runAction.isPending}
                      onClick={() => triggerAction(action)}
                    >
                      {t(action.code === "send_reply" || action.code === "mark_reply_sent" ? "Review customer reply" : action.label)}
                    </button>
                  );
                })}
              </div>
            ) : otherActionStages.length > 0 ? (
              <div className="stage-other-notice">
                <span>{t("Actions available in:")}</span>
                {otherActionStages.map((stageKey) => (
                  <button key={stageKey} type="button" className="button button-small" onClick={() => slideTo(stageKey)}>
                    {t(STAGE_LABELS[stageKey])} <Icon name="arrow-right" size={14} />
                  </button>
                ))}
              </div>
            ) : null}

            {runAction.isError ? (
              <p className="error-text" role="alert">{errorText(runAction.error)}</p>
            ) : null}
          </div>
        </div>
      </div>

      {inspected.key === "schedule" && scheduleExtra ? <section className="card">{scheduleExtra}</section> : null}

      {renderDetails ? renderDetails(inspected.key, history) : <section className="card compact">{history}</section>}

      <Dialog
        open={Boolean(reasonAction)}
        title={reasonAction ? t(reasonAction.label) : ""}
        onClose={() => setReasonAction(null)}
        testId="progress-reason-dialog"
        footer={
          <>
            <button type="button" className="button" onClick={() => setReasonAction(null)}>{t("Cancel")}</button>
            <button
              type="button"
              className={`button ${reasonAction?.code === "cancel" || reasonAction?.code === "decline" ? "button-danger" : "button-primary"}`}
              data-testid="progress-reason-submit"
              disabled={runAction.isPending || !reasonText.trim()}
              onClick={() => reasonAction && runAction.mutate({ action: reasonAction, reason: reasonText.trim() })}
            >
              {runAction.isPending ? t("Sending…") : reasonAction ? t(reasonAction.label) : t("Confirm")}
            </button>
          </>
        }
      >
        {reasonAction?.code === "cancel" ? (
          <p className="small muted">{t("Stock holds, machine time and draft purchase requests for this order are released.")}</p>
        ) : null}
        <label className="small field">
          <span>{t("Reason")}</span>
          <textarea
            value={reasonText}
            maxLength={500}
            data-testid="progress-reason-input"
            onChange={(event) => setReasonText(event.target.value)}
          />
        </label>
        {runAction.isError ? <p className="error-text" role="alert">{errorText(runAction.error)}</p> : null}
      </Dialog>
    </section>
  );
}
