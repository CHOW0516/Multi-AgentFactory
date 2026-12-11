import "./components.css";
import type { ReactNode } from "react";
import { Icon } from "../shell/icons";
import { useText } from "../i18n/locale";

const pageIcons: Record<string, string> = { Schedule: "schedule", Dashboards: "dashboards", Settings: "settings",
  Approvals: "approvals", Orders: "orders", Materials: "materials", Quotations: "quotations", History: "history",
  "Line simulator": "line" };

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  const t = useText();
  const name = Object.keys(pageIcons).find((key) => title === key || title === t(key));
  return (
    <div className="page-header">
      <div className="page-header-main">
        {name && <span className="page-symbol"><Icon name={pageIcons[name]} size={22} /></span>}
        <div>
          <h1>{t(title)}</h1>
          {subtitle ? <div className="page-header-subtitle muted">{typeof subtitle === "string" ? t(subtitle) : subtitle}</div> : null}
        </div>
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </div>
  );
}
