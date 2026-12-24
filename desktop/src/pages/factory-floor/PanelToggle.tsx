// The small arrow on the edge of the list on the Factory floor and the Agent map. It hides the list and brings it back.
import { useState } from "react";
import { useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";

/** Whether the person hid the panel. Remembered on this computer. */
export function useHiddenPanel(storageKey: string) {
  const [hidden, setHidden] = useState(() => localStorage.getItem(storageKey) === "true");
  return [hidden, (next: boolean) => {
    setHidden(next);
    localStorage.setItem(storageKey, String(next));
  }] as const;
}

export function PanelToggle({ hidden, onChange }: { hidden: boolean; onChange: (hidden: boolean) => void }) {
  const t = useText();
  const label = hidden ? t("Show panel") : t("Hide panel");
  return <button type="button" className="floor-side-toggle" aria-expanded={!hidden} aria-label={label} data-tooltip={label} onClick={() => onChange(!hidden)}>
    <Icon name={hidden ? "chevron-right" : "chevron-left"} size={16} />
  </button>;
}
