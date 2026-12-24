// Shows a PO file with Chromium's built-in PDF viewer.
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { USE_MOCKS, apiFetch } from "../api/client";
import { useText } from "../i18n/locale";

/** One download for everyone who shows this file. A stored file never changes, so a data refresh does not load it again. */
export function fileQuery(path: string) {
  return queryOptions({
    queryKey: ["file", path.replace(/^\/api\//, "/")], staleTime: "static", gcTime: 60_000, retry: false,
    queryFn: ({ queryKey, signal }) => apiFetch<Blob>(queryKey[1], { signal }),
  });
}

export function PdfViewer({ path, title = "Purchase order", onePage }: { path: string | null; title?: string; onePage?: boolean }) {
  const t = useText();
  const outside = path !== null && /^https?:\/\//i.test(path);
  const file = useQuery({ ...fileQuery(path ?? ""), enabled: Boolean(path) && !USE_MOCKS && !outside });
  const [url, setUrl] = useState<string>();
  const shown = file.data && /^(application\/pdf|image\/(png|jpeg|webp))$/i.test(file.data.type) ? file.data : null;
  useEffect(() => {
    if (!shown) return;
    const made = URL.createObjectURL(shown);
    setUrl(made);
    return () => { URL.revokeObjectURL(made); setUrl(undefined); };
  }, [shown]);
  if (!path) return <p className="empty-state">{t("No document.")}</p>;
  if (USE_MOCKS) {
    return (
      <div className="pdf-placeholder" role="img" aria-label={title}>
        <strong>{title}</strong>
        <span className="muted">{t("The PDF shows here when connected to the server.")}</span>
      </div>
    );
  }
  const source = outside ? path : url;
  if (!source) return <p className="empty-state">{t(file.isError || (file.data && !shown) ? "Could not load this." : "Loading")}</p>;
  return <iframe className="pdf-viewer" title={title} src={onePage ? `${source}#navpanes=0&view=FitH` : source} />;
}
