// A 3D object on a page. three.js loads on its own, so the text beside it never waits for it.
import "./solid-picture.css";
import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { BuildItem } from "./studio";

export const canDraw3D = typeof WebGL2RenderingContext !== "undefined";
export const CLOSER = 1.5; // how much larger the picture gets under the pointer

/** Grows the picture around the pointer: the place under it stays still. */
function lookCloser(event: PointerEvent<HTMLElement>) {
  if (event.pointerType !== "mouse") return; // a finger has no hover
  const canvas = event.currentTarget.querySelector("canvas");
  const box = event.currentTarget.getBoundingClientRect();
  if (canvas) canvas.style.transform = `translate(${(1 - CLOSER) * (event.clientX - box.left)}px, ${(1 - CLOSER) * (event.clientY - box.top)}px) scale(${CLOSER})`;
}
function lookFromAfar(event: PointerEvent<HTMLElement>) {
  event.currentTarget.querySelector("canvas")?.style.removeProperty("transform");
}

/** `contents` names what the object shows: it is only built again when that changes. While it is null, the picture waits. */
export function SolidPicture({ label, contents, build }: { label: string; contents: string | null; build: BuildItem }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latestBuild = useRef(build);
  latestBuild.current = build;
  const [unavailable, setUnavailable] = useState(!canDraw3D);

  // Before the page is painted, so an object that was built before is there at once.
  useLayoutEffect(() => {
    if (unavailable || contents === null) return;
    let left = false;
    let leave = () => {};
    const failed = () => { if (!left) setUnavailable(true); };
    import("./studio").then(({ showOn }) => {
      if (!left && canvasRef.current) leave = showOn(canvasRef.current, contents, () => latestBuild.current(), failed);
    }).catch(failed);
    return () => { left = true; leave(); };
  }, [unavailable, contents]);

  if (unavailable) return null;
  return (
    <figure className="object-picture" onPointerMove={lookCloser} onPointerLeave={lookFromAfar} onPointerCancel={lookFromAfar}>
      <canvas ref={canvasRef} data-live-canvas role="img" aria-label={label} data-testid="solid-picture" />
    </figure>
  );
}
