// A 3D object on a page. three.js loads on its own, so the text beside it never waits for it.
import { useEffect, useRef, useState } from "react";
import { useText } from "../i18n/locale";
import type { SolidItem, Turntable } from "./turntable";

/** `contents` names what the object shows: it is only built again when that changes. */
export function SolidPicture({ label, contents, build }: { label: string; contents: string; build: () => Promise<SolidItem> }) {
  const t = useText();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latestBuild = useRef(build);
  latestBuild.current = build;
  const [turntable, setTurntable] = useState<Turntable | null>(null);
  const [unavailable, setUnavailable] = useState(typeof WebGL2RenderingContext === "undefined");

  useEffect(() => {
    if (unavailable) return;
    let current: Turntable | null = null;
    let left = false;
    import("./turntable").then(({ createTurntable }) => {
      if (left || !canvasRef.current) return;
      current = createTurntable(canvasRef.current);
      setTurntable(current);
    }).catch(() => { if (!left) setUnavailable(true); });
    return () => {
      left = true;
      setTurntable(null);
      current?.destroy();
    };
  }, [unavailable]);

  useEffect(() => {
    if (!turntable) return;
    let left = false;
    latestBuild.current().then((item) => { if (!left) turntable.show(item); }, () => { if (!left) setUnavailable(true); });
    return () => { left = true; };
  }, [turntable, contents]);

  if (unavailable) return null;
  return (
    <figure className="solid-picture">
      <canvas ref={canvasRef} tabIndex={0} role="img" aria-label={label} data-testid="solid-picture" data-ready={turntable ? "true" : undefined} />
      <figcaption>{t("Press to spin, drag to turn")}</figcaption>
    </figure>
  );
}
