// What the customer printed about the material (PO first, then the drawing), beside the material rows of the design review.
import type { StatedMaterial, StockChoice } from "../../api/types";
import { useText } from "../../i18n/locale";

export function StatedMaterialNotes({ items, usedIds, onUse }: {
  items: StatedMaterial[]; usedIds: string[];
  onUse?: (item: StatedMaterial, choice: StockChoice) => void; // left out for a reused design, which cannot be edited
}) {
  const t = useText();
  return <ul className="dfm-stated" aria-label={t("Material stated by the customer")}>
    {items.map((item) => {
      const key = `${item.source}:${item.part_number}:${item.text}`;
      const from = t(item.source === "po" ? "From the PO: “{text}”" : "From the drawing: “{text}”", { text: item.text });
      const { suggestion } = item;
      const used = suggestion && usedIds.includes(suggestion.material_id);
      if (item.status === "match" || used) {
        return <li key={key} className="small muted">{from}. {t("Check it before you continue.")}</li>;
      }
      if (item.status === "unknown") {
        return <li key={key} className="banner">{from}. {t("The app does not know this material. Compare it with the list above.")}</li>;
      }
      const saved = item.saved.map((row) => row.code).join(", ");
      return <li key={key} className="banner banner-warning" role="alert">
        <span>{from}. {saved
          ? t("The saved material for this part is {code}. Choose the right one.", { code: saved })
          : t("This part has no saved material.")}</span>
        {!onUse ? <span>{t("To use another material, start a new DFM.")}</span> : suggestion ? <button type="button" className="button button-small" onClick={() => onUse(item, suggestion)}>
          {t("Use {code}", { code: suggestion.code })}
        </button> : <span>{t("No single stock material fits. Pick one from the list below.")}</span>}
      </li>;
    })}
  </ul>;
}
