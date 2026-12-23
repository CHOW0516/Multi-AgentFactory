// Who made the map behind the real surroundings. Said in full once per start of the app, then kept behind a small button.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { apiFetch } from "../../../api/client";
import type { FloorSite } from "../../../api/types";
import { useText } from "../../../i18n/locale";
import "./map-credit.css";

const SHOWN_MS = 5000;
let alreadyShown = false;

export function MapCreditLink() {
  const t = useText();
  return <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">{t("© OpenStreetMap contributors")}</a>;
}

export function MapCredit() {
  const { data: site } = useQuery({ queryKey: ["floor-site"], queryFn: ({ signal }) => apiFetch<FloorSite | null>("/floor/site", { signal }), staleTime: Infinity });
  return site ? <Credit /> : null;
}

function Credit() {
  const t = useText();
  const [open, setOpen] = useState(!alreadyShown);
  const [asked, setAsked] = useState(false); // opened by hand: stays until it is closed or the floor is used

  useEffect(() => {
    if (!open) return;
    const fold = () => { alreadyShown = true; setOpen(false); };
    const timer = asked ? undefined : setTimeout(fold, SHOWN_MS);
    const onCanvas = (event: Event) => { if (event.target instanceof Element && event.target.closest("[data-live-canvas]")) fold(); };
    const uses = ["pointerdown", "wheel", "keydown"];
    for (const use of uses) document.addEventListener(use, onCanvas, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      for (const use of uses) document.removeEventListener(use, onCanvas, { capture: true });
    };
  }, [open, asked]);

  return (
    <div className="map-credit" data-open={open || undefined}>
      <button type="button" aria-label={t("About the map")} aria-expanded={open} onClick={() => { setAsked(true); setOpen(!open); }}>i</button>
      <span className="map-credit-text"><MapCreditLink /></span>
    </div>
  );
}
