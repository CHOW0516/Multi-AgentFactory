import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { API_BASE_URL, apiFetch } from "../../api/client";
import type { GoogleMailStatus } from "../../api/types";
import { ConfirmDialog } from "../../components/Dialog";
import { QueryState } from "../../components/QueryState";
import { errorText } from "../../components/server-text";
import { useText } from "../../i18n/locale";
import { useAuthStore } from "../../shell/auth-store";
import { useState } from "react";
import { Link } from "react-router-dom";

export function MailboxTab() {
  const role = useAuthStore((state) => state.user?.role);
  const token = useAuthStore((state) => state.token);
  const cache = useQueryClient();
  const t = useText();
  const [confirm, setConfirm] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const query = useQuery({ queryKey: ["google-mail"], enabled: role === "admin",
    queryFn: () => apiFetch<GoogleMailStatus>("/integrations/google/status"), refetchInterval: 15000 });
  const refresh = () => {
    void cache.invalidateQueries({ queryKey: ["google-mail"] });
    void cache.invalidateQueries({ queryKey: ["mailbox"] });
  };
  const connect = useMutation({ mutationFn: async () => {
    if (!window.factoryGoogleMail || !token) throw new Error("Connect from the Factory Commit desktop app.");
    await window.factoryGoogleMail.connect(API_BASE_URL, token);
  }, onSettled: refresh });
  const cleanup = useMutation({
    mutationFn: () => apiFetch<{ moved: number; orders: string[] }>("/orders/not-po-cleanup", { method: "POST" }),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ["orders"] }); void cache.invalidateQueries({ queryKey: ["guide"] }); },
  });
  const disconnect = useMutation({ mutationFn: () => apiFetch("/integrations/google/disconnect", { method: "POST" }), onSettled: refresh });
  if (role !== "admin") return null;
  return <QueryState query={query}>{(mail) => <section className="card compact stack" style={{ maxWidth: 640 }} aria-label={t("Shared Gmail mailbox")}>
    <h2 className="section-title">{t("Shared Gmail mailbox")}</h2>
    <p>{t("One organisation mailbox. Only admins can connect or disconnect it.")}</p>
    <dl><dt>{t("Account")}</dt><dd>{mail.account_email ?? t("Not connected")}</dd>
      <dt>{t("Status")}</dt><dd role="status">{mail.status}</dd>
      <dt>{t("Last sync")}</dt><dd>{mail.last_sync_at ? new Date(mail.last_sync_at).toLocaleString() : t("Not yet synced")}</dd></dl>
    {mail.last_error && <p className="error-text" role="alert">{mail.last_error}</p>}
    {mail.source !== "gmail" && <p className="muted">{t("IMAP is active. Set MAIL_SOURCE=gmail on the backend before connecting Google.")}</p>}
    {!mail.configured && <p className="muted">{t("Configure the Google Desktop client and MAIL_TOKEN_KEY on the backend first. See docs/google-mail.md.")}</p>}
    <p className="small muted">{t("Google Testing access may expire after about seven days. Reconnect when asked. Sending always needs a separate approval; uncertain delivery is never automatically resent.")}</p>
    {!window.factoryGoogleMail && <p className="small muted">{t("Connect from the desktop app, which receives Google's local browser callback.")}</p>}
    <div className="row">
      <button className="button button-primary" disabled={!window.factoryGoogleMail || !mail.configured || mail.source !== "gmail" || connect.isPending}
        onClick={() => connect.mutate()}>{t(connect.isPending ? "Waiting for Google…" : mail.account_email ? "Reconnect Google" : "Connect Google")}</button>
      {connect.isPending && <button className="button" onClick={() => void window.factoryGoogleMail?.cancel()}>{t("Cancel")}</button>}
      <button className="button button-danger" disabled={!mail.connected || disconnect.isPending || connect.isPending} onClick={() => setConfirm(true)}>{t("Disconnect")}</button>
    </div>
    {(connect.isError || disconnect.isError) && <p role="alert" className="error-text">{connect.error?.message ?? disconnect.error?.message}</p>}
    <ConfirmDialog open={confirm} title={t("Disconnect shared Gmail?")} danger confirmLabel={t("Disconnect")}
      message={t("Stops new Gmail sync and sends. Existing mail and delivery history stay in the app.")}
      onClose={() => setConfirm(false)} onConfirm={() => { setConfirm(false); disconnect.mutate(); }} />
    <h3 className="section-title">{t("Emails that are not purchase orders")}</h3>
    <p className="small muted">{t("New emails are checked first: only emails with PO words or a real file become orders, and emails the AI finds no PO in go to Not a PO. Use this once to move older non-PO emails out of PO review. Nothing is deleted.")}</p>
    <div className="row">
      <button className="button" data-testid="not-po-cleanup" disabled={cleanup.isPending} onClick={() => setConfirmCleanup(true)}>
        {t("Move non-PO emails out of review")}</button>
      <Link className="button" to="/orders?status=NOT_PO">{t("See Not a PO emails")}</Link>
    </div>
    {cleanup.isSuccess && <p role="status" data-testid="not-po-cleanup-result">
      {cleanup.data.moved === 0 ? t("No non-PO emails found.") : t("Moved {count} emails to Not a PO: {orders}", { count: String(cleanup.data.moved), orders: cleanup.data.orders.join(", ") })}</p>}
    {cleanup.isError && <p role="alert" className="error-text">{errorText(cleanup.error)}</p>}
    <ConfirmDialog open={confirmCleanup} title={t("Move non-PO emails out of review?")} confirmLabel={t("Move them")}
      message={t("Orders from emails with no PO words and no file, or where the AI found no PO number and no items, move to Not a PO. Each one can be brought back with “This is a PO, read it”.")}
      onClose={() => setConfirmCleanup(false)} onConfirm={() => { setConfirmCleanup(false); cleanup.mutate(); }} />
  </section>}</QueryState>;
}
