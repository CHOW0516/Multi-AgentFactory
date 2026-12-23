import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type {
  CustomerMessageOut, ExtractedFieldOut, FieldCorrection, OrderDetail, PlanOptionOut, StageKey, TimelineEntry, UserOut,
} from "../../api/types";
import { fetchOrNull, itemsOf } from "../../components/api-helpers";
import { useChatPanel } from "../../components/chat-store";
import { formatDate, formatDateTime, formatNumber, nameLabel } from "../../components/format";
import { Money } from "../../components/Money";
import { PdfViewer } from "../../components/PdfViewer";
import { QueryState } from "../../components/QueryState";
import { useCan, useCanSeePrices } from "../../components/roles";
import { OrderStatusBadge } from "../../components/StatusBadge";
import { clearFieldDraft, FieldCheck, fieldLabel } from "./FieldCheck";
import { OrderGuideBanner } from "./OrderGuideBanner";
import { OrderActions } from "./OrderActions";
import { OrderProgress } from "./OrderProgress";
import { PlanChoices } from "./PlanChoices";
import { SchedulePlanReview } from "./SchedulePlanReview";
import { StepPicture } from "./StepPicture";
import { useStepMove } from "./step-move";
import { CustomerReplies, useCustomerReplies } from "./CustomerReplies";
import { HuddleCard, useOrderHuddle } from "../../components/AgentHuddle";
import { Timeline } from "./Timeline";
import { formatLocale, useText } from "../../i18n/locale";
import type { OrderFacts } from "../../solid/step-objects";
import { useGuide } from "../../global/guide/guide-store";
import { serverText } from "../../components/server-text";

type DetailTab = "po" | "lines" | "comms" | "history";

export function OrderDetailPage() {
  const t = useText();
  const { orderId = "" } = useParams();
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const openChat = useChatPanel((state) => state.openChat);
  const canCheckFields = useCan("orders.review");
  const canMarkSent = useCan("orders.review");
  const canSeePrices = useCanSeePrices();
  const canReadMail = useCan("email.view");
  const canUseSimulator = useCan("simulator.use");
  const huddle = useOrderHuddle(useCan("orders.view") ? orderId : undefined);
  const replySectionRef = useRef<HTMLElement>(null);
  const fieldsSectionRef = useRef<HTMLElement>(null);
  const [showPoFile, setShowPoFile] = useState(false);
  const [planReviewApprovalId, setPlanReviewApprovalId] = useState<string | null>(null);
  const [detailFocus, setDetailFocus] = useState<DetailTab | null>(null);
  const autoOpenedRef = useRef<string | null>(null);
  const guideTarget = useGuide(({ guide, index }) => guide?.order_id === orderId ? guide.steps[index]?.target : null);
  useEffect(() => {
    if (guideTarget?.startsWith("field:") || guideTarget === "field-check-confirm") {
      setDetailFocus("po");
    }
  }, [guideTarget]);

  const watchingWithPing = useChatPanel((state) => state.open && state.orderPanelId === orderId);
  const orderQuery = useQuery({
    queryKey: ["orders", orderId], queryFn: () => apiFetch<OrderDetail>(`/orders/${orderId}`),
    // The live feed normally refreshes this immediately. Catch missed changes after a disconnect.
    refetchInterval: watchingWithPing ? 15_000 : false,
  });
  const fieldsQuery = useQuery({ queryKey: ["orders", orderId, "fields"], enabled: canSeePrices, queryFn: () => apiFetch<ExtractedFieldOut[]>(`/orders/${orderId}/fields`) });
  const timelineQuery = useQuery({ queryKey: ["orders", orderId, "timeline"], queryFn: () => apiFetch<TimelineEntry[]>(`/orders/${orderId}/timeline`) });
  const planQuery = useQuery({ queryKey: ["orders", orderId, "plan-options"], enabled: canSeePrices, queryFn: () => fetchOrNull<PlanOptionOut[]>(`/orders/${orderId}/plan-options`) });
  const messageQuery = useQuery({ queryKey: ["orders", orderId, "customer-message"], enabled: canSeePrices, queryFn: () => fetchOrNull<CustomerMessageOut>(`/orders/${orderId}/customer-message`) });
  const repliesQuery = useCustomerReplies(orderId, canSeePrices);
  const usersQuery = useQuery({ queryKey: ["users"], queryFn: () => apiFetch<UserOut[]>("/users"), enabled: canCheckFields, retry: false });

  const { shownOrder, passingSteps } = useStepMove(orderQuery.data, searchParams.get("stage"));

  const refreshOrder = () => queryClient.invalidateQueries({ queryKey: ["orders", orderId] });

  const canEdit = useCan("email.draft");
  const [edit, setEdit] = useState<{ order: string; message_id: string; opening: string; facts: string; closing: string }>();
  const editing = edit?.order === orderId ? edit : undefined;
  const saveDraft = useMutation({
    mutationFn: ({ order, message_id, opening, closing }: NonNullable<typeof edit>) =>
      apiFetch<CustomerMessageOut>(`/orders/${order}/customer-message`, { method: "PATCH", body: { message_id, opening, closing } }),
    onSuccess: (saved, original) => {
      queryClient.setQueryData(["orders", original.order, "customer-message"], saved);
      setEdit(current => current?.message_id === original.message_id ? undefined : current);
      void queryClient.invalidateQueries({ queryKey: ["orders", original.order] });
    },
    onError: (_, original) => { void queryClient.invalidateQueries({ queryKey: ["orders", original.order] }); },
  });

  const confirmFields = useMutation({
    mutationFn: async (corrections: FieldCorrection[]) => {
      const reviewed = Object.fromEntries((fieldsQuery.data ?? []).map(field =>
        [field.id, [field.value, field.corrected_value, field.needs_check]]));
      await apiFetch(`/orders/${orderId}/fields/review`, { method: "POST", body: { reviewed, corrections } });
      clearFieldDraft(orderId);
    },
    onError: () => { void queryClient.invalidateQueries({ queryKey: ["orders", orderId, "fields"] }); },
    onSuccess: () => { void refreshOrder(); void queryClient.invalidateQueries({ queryKey: ["orders"] }); },
  });
  const approvalFor = (draft: CustomerMessageOut) => ({
    message_id: draft.id, recipient: draft.send_to ?? null, subject: draft.subject, draft_text: draft.draft_text,
  });
  const markSent = useMutation({
    mutationFn: (draft: CustomerMessageOut) => apiFetch(`/orders/${orderId}/customer-message/sent`, { method: "POST", body: approvalFor(draft) }),
    onSuccess: () => { void refreshOrder(); void queryClient.invalidateQueries({ queryKey: ["orders"] }); },
  });
  const sendByGmail = useMutation({
    mutationFn: (draft: CustomerMessageOut) => apiFetch(`/orders/${orderId}/customer-message/send`, {
      method: "POST", body: approvalFor(draft),
    }),
    onSettled: () => { void refreshOrder(); void queryClient.invalidateQueries({ queryKey: ["orders"] }); },
  });

  const userName = (userId: string | null) => itemsOf(usersQuery.data).find((user) => user.id === userId)?.name;

  // Auto-open embedded plan review when navigating directly to ?stage=schedule and server lists open_plan_review.
  const reviewAction = orderQuery.data?.progress?.actions.find((action) => action.code === "open_plan_review" && action.approval_id);
  const requestedStage = searchParams.get("stage");
  useEffect(() => {
    setShowPoFile(false);
    setDetailFocus(null);
    setPlanReviewApprovalId(null);
    autoOpenedRef.current = null;
  }, [orderId]);
  useEffect(() => {
    if (requestedStage === "schedule" && reviewAction?.approval_id && autoOpenedRef.current !== reviewAction.approval_id) {
      autoOpenedRef.current = reviewAction.approval_id;
      setPlanReviewApprovalId(reviewAction.approval_id);
    }
  }, [requestedStage, reviewAction?.approval_id]);

  return (
    <QueryState query={orderQuery} rows={8}>
      {(latestOrder) => {
        const order = shownOrder ?? latestOrder;
        const needsFieldCheck = order.status === "NEEDS_FIELD_CHECK";
        const message = messageQuery.data;
        const plans = planQuery.data ?? [];
        const chosenPlan = plans.find((option) => option.status === "chosen" || option.status === "locked")
          ?? plans.find((option) => option.is_recommended);
        const openTab = detailFocus ?? (message || repliesQuery.data?.length ? "comms" : "po");
        const fieldCheck = (
          <QueryState query={fieldsQuery}>
            {(fields) => (
              <FieldCheck key={orderId} orderId={orderId} fields={fields} editable={needsFieldCheck && canCheckFields} saving={confirmFields.isPending}
                error={confirmFields.isError ? String(confirmFields.error.message) : null}
                onConfirm={(corrections) => confirmFields.mutate(corrections)} userName={userName} />
            )}
          </QueryState>
        );
        const poFile = <PdfViewer path={order.source_document_id ? `/orders/${order.id}/document` : null} title={`PO ${order.po_number ?? ""}`} />;
        const quantity = order.lines.reduce((total, line) => total + Number(line.quantity ?? 0), 0);
        const facts: OrderFacts = {
          purchaseOrderTitle: t("Purchase order"),
          customer: order.customer_name ?? "",
          poNumber: order.po_number ? `PO ${order.po_number}` : "",
          rows: (fieldsQuery.data ?? []).filter((field) => !["po_number", "customer_name", "customer"].includes(field.field_name))
            .map((field) => ({ label: fieldLabel(field.field_name, t), value: field.corrected_value ?? field.value ?? "—", flagged: field.needs_check })),
          finishDate: chosenPlan?.finish_date ?? order.promised_date ?? order.due_date,
          today: new Date().toLocaleDateString("en-CA"),
          language: formatLocale(),
          orderNumber: order.order_number,
          quantityText: t("{count} parts", { count: formatNumber(quantity) }),
        };
        const picture = (stage: StageKey) => stage === "designing" ? null : stage === "po_review" && order.source_document_id ? (
          <div className="step-side">
            {showPoFile ? <div className="step-po-file">{poFile}</div> : <StepPicture stage={stage} facts={facts} />}
            <button type="button" className="button button-small" aria-pressed={showPoFile} onClick={() => setShowPoFile(!showPoFile)}>
              {t(showPoFile ? "Show the 3D picture" : "Show the PO file here")}
            </button>
          </div>
        ) : <StepPicture stage={stage} facts={facts} />;
        const tabs: { key: DetailTab; label: string; count?: number }[] = [
          { key: "po", label: "PO details" },
          { key: "lines", label: "Lines", count: order.lines.length },
          { key: "comms", label: "Plan & communications" },
          { key: "history", label: "History" },
        ];
        const details = (stage: StageKey | null, history: ReactNode) => (
          <section className="card tabbed-card order-details">
            <div className="card-tabs" role="group" aria-label={t("Order sections")}>
              {tabs.map((tab) => (
                <button key={tab.key} type="button" aria-pressed={openTab === tab.key} onClick={() => setDetailFocus(tab.key)}>
                  {t(tab.label)}{tab.count !== undefined ? <span className="segment-pill-count">{tab.count}</span> : null}
                </button>
              ))}
            </div>
            {openTab === "po" ? (
              <div className="split-view">
                <section className="order-section" aria-label={t("Purchase order document")}>
                  <h2 className="section-title">
                    {t("Purchase order")}
                    {canReadMail && order.source_document_id ? (
                      <Link className="section-link small" style={{ marginLeft: 12 }} to={`/mailbox?order=${order.id}`} data-testid="view-in-mail">✉ {t("View in Mail")}</Link>
                    ) : null}
                  </h2>
                  {poFile}
                </section>
                {/* The open PO review step already shows the fields in its card. */}
                {stage === "po_review" && canSeePrices ? null : (
                  <section className="order-section" aria-label={needsFieldCheck ? t("Field check") : t("Extracted fields")}>
                    <h2 className="section-title">{needsFieldCheck ? t("Field check") : t("Extracted fields")}</h2>
                    {fieldCheck}
                  </section>
                )}
              </div>
            ) : null}

            {openTab === "lines" ? (
              <section className="order-section" aria-label={t("Order lines")}>
                <h2 className="section-title">{t("Lines")}</h2>
                <table className="field-table">
                  <thead><tr><th>#</th><th>{t("Part")}</th><th>{t("Rev")}</th><th className="align-right">{t("Quantity")}</th>{canSeePrices ? <th className="align-right">{t("Unit price")}</th> : null}</tr></thead>
                  <tbody>
                    {order.lines.map((line) => (
                      <tr key={line.id}>
                        <td>{line.line_number}</td><td className="mono">{line.part_number_text ?? "—"}</td><td className="mono">{line.revision_text ?? "—"}</td>
                        <td className="align-right">{formatNumber(line.quantity)}</td>
                        {canSeePrices ? <td className="align-right"><Money value={line.unit_price} /></td> : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            ) : null}

            {openTab === "comms" ? (
              <>
                <div className="grid-2">
                  <section className="order-section" aria-label={t("Plan")}>
                    <h2 className="section-title">{t("Plan")}</h2>
                    {chosenPlan ? (
                      <dl className="small">
                        <dt className="muted">{t("Option")}</dt><dd>{nameLabel(chosenPlan.option_type)}</dd>
                        <dt className="muted">{t("Finish")}</dt><dd className="mono">{formatDate(chosenPlan.finish_date)}</dd>
                        {Number(chosenPlan.overtime_hours) > 0 ? <><dt className="muted">{t("Overtime")}</dt><dd className="mono">{chosenPlan.overtime_hours} h</dd></> : null}
                        {chosenPlan.explanation ? <><dt className="muted">{t("Why")}</dt><dd>{serverText(chosenPlan.explanation)}</dd></> : null}
                      </dl>
                    ) : <p className="muted small">{t("No plan yet.")}</p>}
                  </section>
                  <section ref={replySectionRef} className="order-section" aria-label={t("Customer reply")}>
                    <h2 className="section-title">{t("Customer reply")}</h2>
                    {message ? (
                      <>
                        <p className="small muted" data-testid="customer-reply-status">{message.subject} · {message.status === "draft" ? t("draft")
                          : t(message.status === "sent_by_gmail" ? "sent by Gmail {time}" : "marked sent {time}", { time: formatDateTime(message.sent_at) })}</p>
                        {message.status === "draft" && message.send_to ? <p className="small">{t("Send to")}: {message.send_to}</p> : null}
                        {editing ? <>
                          <label>{t("Opening")}
                            <textarea rows={5} style={{ width: "100%" }} maxLength={4000} disabled={saveDraft.isPending}
                              value={editing.opening} onChange={event => setEdit({ ...editing, opening: event.target.value })} />
                          </label>
                          <pre className="message-preview">{editing.facts}</pre>
                          <label>{t("Closing")}
                            <textarea rows={3} style={{ width: "100%" }} maxLength={4000} disabled={saveDraft.isPending}
                              value={editing.closing} onChange={event => setEdit({ ...editing, closing: event.target.value })} />
                          </label>
                          {editing.message_id !== message.id || message.status !== "draft"
                            ? <p role="alert">{t("Draft changed. Copy your edits before cancelling.")}</p>
                            : saveDraft.isError && <p role="alert">{saveDraft.error.message}</p>}
                          <div className="dialog-footer">
                            <button className="button" disabled={saveDraft.isPending} onClick={() => setEdit(undefined)}>{t("Cancel")}</button>
                            <button className="button button-primary" disabled={saveDraft.isPending || message.id !== editing.message_id ||
                              message.status !== "draft" || !editing.opening.trim() || !editing.closing.trim() || editing.closing.trim().includes("\n\n")}
                              onClick={() => saveDraft.mutate(editing)}>{t("Save draft")}</button>
                          </div>
                        </> : <>
                        <pre className="message-preview" data-testid="customer-reply-draft">{message.draft_text}</pre>
                        {canEdit && message.status === "draft" && message.draft_text.split("\n\n").length >= 3 &&
                          <button type="button" className="button button-small" disabled={markSent.isPending || sendByGmail.isPending}
                            onClick={() => {
                              saveDraft.reset();
                              const parts = message.draft_text.split("\n\n");
                              setEdit({ order: orderId, message_id: message.id, closing: parts.pop()!, facts: parts.pop()!, opening: parts.join("\n\n") });
                            }}>{t("Edit reply")}</button>}
                        {canMarkSent && message.status === "draft" ? (
                          <div className="dialog-footer">
                            {message.can_send_by_gmail ? (
                              <button type="button" className="button button-primary" data-testid="send-reply-gmail"
                                  disabled={markSent.isPending || sendByGmail.isPending} onClick={() => sendByGmail.mutate(message)}>
                                  {t(sendByGmail.isPending ? "Sending…" : "Approve and send by Gmail")}
                              </button>
                            ) : message.requires_gmail ? (
                              <p className="small muted">{t("Check the recipient, Gmail connection and sending permission before approving this reply.")}</p>
                            ) : (
                              <button type="button" className="button button-primary" disabled={markSent.isPending} onClick={() => markSent.mutate(message)}>
                                {t("Mark as sent")}
                              </button>
                            )}
                          </div>
                        ) : null}
                        {message.status === "draft" && !message.can_send_by_gmail && !message.requires_gmail && canMarkSent ? (
                          <p className="small muted">{t("The app does not email this reply. Send it yourself, then press Mark as sent. Connect the shared Gmail (Settings, Mailbox) to send it from here.")}</p>
                        ) : null}
                        {markSent.isError ? <p className="error-text" role="alert">{markSent.error.message}</p> : null}
                        {sendByGmail.isError ? <p className="error-text" role="alert">{sendByGmail.error.message}</p> : null}
                        </>}
                      </>
                    ) : <p className="muted small">{t("No reply drafted yet.")}</p>}
                  </section>
                </div>

                {repliesQuery.data?.length ? (
                  <section className="order-section" aria-label={t("Customer replies")}>
                    <h2 className="section-title">{t("Customer replies")}</h2>
                    <CustomerReplies order={order} replies={repliesQuery.data} />
                  </section>
                ) : null}

                {huddle ? (
                  <section className="huddle-callout" aria-label={t("Agent huddle")}>
                    <h2 className="section-title">{t("Agent huddle")}</h2>
                    <HuddleCard huddle={huddle} orderId={orderId} />
                  </section>
                ) : null}
              </>
            ) : null}
            {openTab === "history" ? <div className="order-tab-history">{history}</div> : null}
          </section>
        );
        return (
          <div className="stack order-page">
            <header className="order-head">
              <h1>{order.order_number}</h1>
              <dl>
                <div><dt>{t("Customer")}</dt><dd>{order.customer_name ?? "—"}</dd></div>
                <div><dt>{t("PO")}</dt><dd>{order.po_number ?? "—"}</dd></div>
                <div><dt>{t("Due")}</dt><dd>{formatDate(order.due_date)}</dd></div>
                <div><dt>{t("Promised")}</dt><dd>{order.promised_date ? formatDate(order.promised_date) : t("Not yet")}</dd></div>
                {order.late_risk ? <div><dt>{t("Late risk")}</dt><dd className="order-head-late">{t("At risk")}</dd></div> : null}
              </dl>
              <div className="page-actions">
                <OrderStatusBadge state={order.status} testId="order-status" />
                {!order.progress ? <OrderActions order={order} /> : null}
                {canUseSimulator && order.lines.some((line) => line.part_id) ? (
                  <Link className="button" to={`/line-simulator?order=${order.id}`} data-testid="open-simulator">{t("Try in simulator")}</Link>
                ) : null}
                <button type="button" className="button" onClick={() => openChat({ id: order.id })}>{t("Ask Ping")}</button>
              </div>
            </header>
            <OrderGuideBanner orderId={order.id} />

            {order.progress ? (
              <OrderProgress
                key={order.id}
                order={order}
                progress={order.progress}
                passingSteps={passingSteps}
                timeline={timelineQuery.data ?? []}
                onOpenPlanReview={(approvalId) => setPlanReviewApprovalId(approvalId)}
                onReviewReply={() => {
                  setDetailFocus("comms");
                  requestAnimationFrame(() => replySectionRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" }));
                }}
                onReviewFields={() => {
                  setShowPoFile(true);
                  requestAnimationFrame(() => fieldsSectionRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" }));
                }}
                renderPicture={picture}
                renderDetails={details}
                stageContent={{
                  po_review: canSeePrices ? (
                    <section ref={fieldsSectionRef} aria-label={needsFieldCheck ? t("Field check") : t("Extracted fields")}>{fieldCheck}</section>
                  ) : null,
                  production: chosenPlan ? (
                    <dl className="production-plan">
                      <div><dt>{t("Planned finish")}</dt><dd>{formatDate(chosenPlan.finish_date)}</dd></div>
                      {Object.keys(chosenPlan.machine_load ?? {}).length ? <div><dt>{t("Machines")}</dt><dd>{Object.keys(chosenPlan.machine_load ?? {}).join(", ")}</dd></div> : null}
                    </dl>
                  ) : null,
                  schedule: <PlanChoices plans={plans} chosenId={chosenPlan?.id} dueDate={order.due_date} />,
                }}
                scheduleExtra={planReviewApprovalId ? (
                  <SchedulePlanReview
                    approvalId={planReviewApprovalId}
                    orderId={order.id}
                    promisedDate={order.promised_date}
                    actions={order.progress.actions}
                    huddle={huddle}
                    onClose={() => setPlanReviewApprovalId(null)}
                  />
                ) : null}
              />
            ) : null}

            {!order.progress ? details(null,
              <QueryState query={timelineQuery}>{(entries) => <Timeline entries={entries} />}</QueryState>) : null}
          </div>
        );
      }}
    </QueryState>
  );
}
