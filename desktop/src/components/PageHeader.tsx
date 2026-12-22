import "./components.css";
import type { ReactNode } from "react";
import { useText } from "../i18n/locale";

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  const t = useText();
  return (
    <div className="page-header">
      <div className="page-header-main">
        <h1>{t(title)}</h1>
        {subtitle ? <div className="page-header-subtitle muted">{typeof subtitle === "string" ? t(subtitle) : subtitle}</div> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </div>
  );
}
