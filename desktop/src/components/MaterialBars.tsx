// Material needed by an order: how much is covered, how much is short. The exact numbers sit underneath.
import type { MaterialNeed } from "../api/types";
import { useText } from "../i18n/locale";
import { Icon } from "../shell/icons";
import { formatDate, formatNumber } from "./format";
import { nameText } from "../i18n/names";

export function MaterialBars({ needs }: { needs: MaterialNeed[] }) {
  const t = useText();
  return (
    <ul className="material-bars" data-testid="material-bars">
      {needs.map((need) => {
        const needed = Number(need.needed);
        const short = Math.min(Math.max(Number(need.short), 0), needed);
        const covered = needed > 0 ? ((needed - short) / needed) * 100 : 100;
        return (
          <li key={need.material_id} data-short={short > 0 || undefined}>
            <span className="mono" data-tooltip={nameText(need.material_name)}>{need.material_code}</span>
            <span className="material-bar" aria-hidden="true"><i style={{ width: `${covered}%` }} /></span>
            <span className="inline-icon">
              <Icon name={short > 0 ? "warning" : "check"} size={14} />
              {short > 0
                ? <>{t("Short {short} of {needed} {unit}", { short: formatNumber(need.short), needed: formatNumber(need.needed), unit: need.unit })}
                  {need.arrives ? <small className="muted">{t("Arrives")} {formatDate(need.arrives)}</small> : null}</>
                : `${formatNumber(need.needed)} ${need.unit}`}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
