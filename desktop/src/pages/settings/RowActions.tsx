import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { apiFetch } from "../../api/client";
import { ConfirmDialog } from "../../components/Dialog";
import { errorText } from "../../components/server-text";
import { useText } from "../../i18n/locale";

/** Edit and Delete at the end of a table row. Delete asks first, and a refusal is shown in the row. */
export function RowActions({ path, invalidate, name, title, message, onEdit, verb = "Delete" }: {
  path: string; invalidate: string; name: string; title: string; message: string; onEdit?: () => void; verb?: "Delete" | "Remove";
}) {
  const t = useText();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const close = useCallback(() => setAsking(false), []);
  const remove = useMutation({
    mutationFn: () => apiFetch<void>(path, { method: "DELETE" }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [invalidate] }), // also after a refusal: someone else may have removed it
  });
  return (
    <>
      <div className="row" style={{ flexWrap: "nowrap" }}>
        {onEdit ? <button type="button" className="button button-small" aria-label={t("Edit {name}", { name })} onClick={onEdit}>{t("Edit")}</button> : null}
        <button type="button" className="button button-small" disabled={remove.isPending}
          aria-label={t(verb === "Delete" ? "Delete {name}" : "Remove {name}", { name })} onClick={() => setAsking(true)}>{t(verb)}</button>
      </div>
      {remove.isError ? <p className="error-text small" role="alert">{errorText(remove.error)}</p> : null}
      <ConfirmDialog open={asking} title={title} message={message} confirmLabel={t(verb)} danger onClose={close}
        onConfirm={() => { close(); remove.mutate(); }} />
    </>
  );
}
