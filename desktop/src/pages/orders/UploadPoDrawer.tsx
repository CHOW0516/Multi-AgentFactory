// Upload a PO file by drag and drop, file picker, or the desktop file dialog.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type DragEvent } from "react";
import { useNavigate } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { OrderSummary } from "../../api/types";
import { Drawer } from "../../components/Dialog";
import { threadsKey, useChatAccount } from "../../global/chat/threads";
import { desktop, isElectron } from "../../shell/desktop-bridge";
import { errorText } from "../../components/server-text";
import { useText } from "../../i18n/locale";

const ACCEPTED_TYPES = ".pdf,.png,.jpg,.jpeg,.tif,.tiff";
const MAX_BYTES = 20 * 1024 * 1024;

export function UploadPoDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useText();
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const queryClient = useQueryClient();
  const account = useChatAccount();
  const navigate = useNavigate();

  const upload = useMutation({
    mutationKey: ["po-upload"],
    mutationFn: ({ chosen }: { chosen: File; startedAt: number }) => {
      const form = new FormData();
      form.append("file", chosen, chosen.name);
      return apiFetch<OrderSummary>("/orders/upload", { method: "POST", body: form });
    },
    onSuccess: (order, { startedAt }) => {
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      void queryClient.invalidateQueries({ queryKey: threadsKey(account) });
      setFile(null);
      onClose();
      if (order?.id) navigate(`/orders/${order.id}`, { state: { poUploadStartedAt: startedAt } });
    },
    onError: (caught) => setError(errorText(caught)),
  });

  function choose(candidate: File | null) {
    setError(null);
    if (!candidate) return;
    if (candidate.size > MAX_BYTES) { setError("The file is larger than 20 MB."); return; }
    if (!/\.(pdf|png|jpe?g|tiff?)$/i.test(candidate.name)) { setError("Use a PDF or an image (PNG, JPG, TIFF)."); return; }
    setFile(candidate);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    choose(event.dataTransfer.files[0] ?? null);
  }

  async function pickWithDesktopDialog() {
    const picked = await desktop.openFile();
    if (picked) choose(new File([picked.data], picked.name));
  }

  return (
    <Drawer open={open} title={t("Upload a purchase order")} onClose={onClose}>
      <p className="muted small">{t("The Order agent reads it the same way as an emailed PO.")}</p>
      <label data-guide="field:po-file" className={`drop-zone${dragging ? " dragging" : ""}`}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)} onDrop={onDrop}>
        <input type="file" accept={ACCEPTED_TYPES} className="visually-hidden"
          onChange={(event) => choose(event.target.files?.[0] ?? null)} aria-label={t("PO file")} />
        <strong>{t("Drop the PO file here")}</strong>
        <span className="muted small">{t("or click to choose (PDF, PNG, JPG, TIFF, up to 20 MB)")}</span>
      </label>
      {isElectron ? <button type="button" className="link-button" onClick={() => void pickWithDesktopDialog()}>{t("Open file dialog…")}</button> : null}
      {file ? <p>{t("Selected:")} <strong>{file.name}</strong></p> : null}
      {error ? <p className="error-text" role="alert">{t(error)}</p> : null}
      <div className="dialog-footer">
        <button type="button" className="button" onClick={onClose}>{t("Cancel")}</button>
        <button type="button" className="button button-primary" data-guide="upload-submit" disabled={!file || upload.isPending}
          onClick={() => {
            // The mutation cache knows at once: a second press can come before the button is drawn as disabled, and would make a second order.
            if (file && !queryClient.isMutating({ mutationKey: ["po-upload"] })) upload.mutate({ chosen: file, startedAt: Date.now() });
          }}>
          {upload.isPending ? t("Uploading…") : t("Upload")}
        </button>
      </div>
    </Drawer>
  );
}
