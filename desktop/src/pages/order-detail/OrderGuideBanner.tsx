// What blocks this order, in plain words, with a Show me button that starts Ping's guide.
// Opening the page from a "Fix it" link (?guide=1) starts the guide right away.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { apiFetch } from "../../api/client";
import { GlowSpots } from "../../global/guide/GlowSpots";
import { useGuide, type OrderGuide } from "../../global/guide/guide-store";
import { useText } from "../../i18n/locale";
import { serverText } from "../../components/server-text";

export function OrderGuideBanner({ orderId }: { orderId: string }) {
  const t = useText();
  const [searchParams, setSearchParams] = useSearchParams();
  const start = useGuide((state) => state.start);
  const askPing = useGuide((state) => state.askPing);
  const started = useRef<string | null>(null);
  const guideQuery = useQuery({
    queryKey: ["orders", orderId, "guide"],
    queryFn: ({ signal }) => apiFetch<OrderGuide | null>(`/orders/${orderId}/guide`, { signal }),
    refetchInterval: 20_000,
  });
  const guide = guideQuery.data ?? null;
  const wantsGuide = searchParams.get("guide") === "1";

  useEffect(() => {
    if (!wantsGuide) { started.current = null; return; }  // so the next "Show me where" starts it again
    if (!guideQuery.isSuccess || started.current === orderId) return;
    started.current = orderId;
    const next = new URLSearchParams(searchParams);
    next.delete("guide");
    setSearchParams(next, { replace: true });
    if (guide) start(guide);
  }, [wantsGuide, guideQuery.isSuccess, guide, orderId, searchParams, setSearchParams, start]);

  if (!guide) return null;
  const pingStep = guide.steps.find((step) => step.ping_prompt);
  return <>
    <section className={`card compact guide-banner${guide.owner === "system" ? " guide-banner-system" : ""}`}
      role="alert" data-testid="order-guide-banner">
      <div className="guide-banner-text">
        <strong>{t("Ping: {problem}", { problem: t(guide.title) })}</strong>
        <span>{serverText(guide.fix)}</span>
      </div>
      <div className="row">
        {pingStep?.ping_prompt ? <button type="button" className="button button-small"
          onClick={() => askPing(pingStep.ping_prompt as string)}>{t("Ask Ping to do it")}</button> : null}
        <button type="button" className="button button-primary button-small" data-testid="guide-show-me"
          onClick={() => start(guide)}>{t("Show me")}</button>
      </div>
    </section>
    <GlowSpots targets={guide.glow} />
  </>;
}
