// Shows a PO file with Chromium's built-in PDF viewer.
import { useEffect, useState } from "react";
import { USE_MOCKS, apiFetch } from "../api/client";
import { useText } from "../i18n/locale";

export function PdfViewer({ path, title = "Purchase order" }: { path: string | null; title?: string }) {
  const t = useText();
  const [preview, setPreview] = useState<{ path: string; url?: string }>();
  useEffect(() => {
    if (!path || USE_MOCKS || /^https?:\/\//i.test(path)) return;
    const controller = new AbortController();
    let url: string | undefined;
    apiFetch<Blob>(path.replace(/^\/api\//, "/"), { signal: controller.signal }).then(file => {
      if (controller.signal.aborted) return;
      if (!/^(application\/pdf|image\/(png|jpeg|webp))$/i.test(file.type)) throw new Error("Unsupported preview");
      url = URL.createObjectURL(file);
      setPreview({ path, url });
    }).catch(() => {
      if (!controller.signal.aborted) setPreview({ path });
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);
  if (!path) return <p className="empty-state">{t("No document.")}</p>;
  if (USE_MOCKS) {
    return (
      <div className="pdf-placeholder" role="img" aria-label={title}>
        <strong>{title}</strong>
        <span className="muted">{t("The PDF shows here when connected to the server.")}</span>
      </div>
    );
  }
  const source = /^https?:\/\//i.test(path) ? path : preview?.path === path ? preview.url : undefined;
  if (!source) return <p className="empty-state">{t(preview?.path === path ? "Could not load this." : "Loading")}</p>;
  return <iframe className="pdf-viewer" title={title} src={source} />;
}
