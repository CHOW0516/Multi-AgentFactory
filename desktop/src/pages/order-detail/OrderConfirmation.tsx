// The order confirmation PDF that goes out with the reply: look at it before the email is sent.
import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import type { CustomerMessageOut, OrderDetail } from "../../api/types";
import { Drawer } from "../../components/Dialog";
import { PdfViewer } from "../../components/PdfViewer";
import { useCan } from "../../components/roles";
import { useText } from "../../i18n/locale";
import { downloadFile } from "../../api/client";

export function OrderConfirmation({ order, message }: { order: OrderDetail; message: CustomerMessageOut }) {
  const t = useText();
  const canEditCompany = useCan("settings.manage");
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const close = useCallback(() => setOpenedAt(null), []);
  if (message.confirmation === "needs_company") {
    return <p className="small muted">{t("No order confirmation PDF is attached yet: the company name is missing in Settings.")}{" "}
      {canEditCompany ? <Link to="/settings?tab=company">{t("Add company details")}</Link> : t("Ask an admin to add it.")}</p>;
  }
  if (message.confirmation !== "ready") return null;
  const path = `/orders/${order.id}/customer-message/confirmation`;
  const name = `Order confirmation ${order.order_number}.pdf`;
  return (
    <div className="row small" style={{ marginBottom: "var(--space-3)" }} data-testid="order-confirmation">
      <span>{t(message.requires_gmail ? "Attached" : "Attach this file")}: {name}</span>
      <button type="button" className="button button-small" onClick={() => setOpenedAt(Date.now())}>{t("View PDF")}</button>
      {!message.requires_gmail && <button type="button" className="button button-small" onClick={() => void downloadFile(path, name)}>{t("Download")}</button>}
      <Drawer open={openedAt !== null} title={name} onClose={close} wide>
        {/* The viewer keeps a file once loaded. The time makes it load again, in case the company details changed. */}
        {openedAt !== null && <PdfViewer path={`${path}?opened=${openedAt}`} title={name} onePage />}
      </Drawer>
    </div>
  );
}
