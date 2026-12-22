import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PingEngine } from "../../global/chat/ping3d/engine";
import idle from "../../global/chat/sprites/idle.png";

const walkingSpeed = 70;  // pixels a second
const restSeconds = 1.4;  // at each end, before turning back
const between = (low: number, high: number) => low + Math.random() * (high - low);

/** Ping strolls along the bottom of the page and jumps now and then. Decoration only: it takes no clicks. */
export function WalkingPing() {
  const path = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLSpanElement>(null);
  const [engine, setEngine] = useState<PingEngine | null>(null);
  const [walk, setWalk] = useState({ side: "left", seconds: 0 });
  const [walking, setWalking] = useState(false);
  const [jumping, setJumping] = useState(false);

  // Ping in 3D where the machine can draw it, and the picture everywhere else.
  useEffect(() => {
    if (typeof WebGL2RenderingContext === "undefined") return;
    let gone = false;
    void import("../../global/chat/ping3d/engine").then(({ pingEngine }) => { if (!gone) setEngine(pingEngine()); })
      .catch(() => { /* The picture stays. */ });
    return () => { gone = true; };
  }, []);
  useLayoutEffect(() => {
    if (!engine || !stage.current) return;
    const detach = engine.attach(stage.current, () => setEngine(null));
    return () => { engine.look(null); detach(); };
  }, [engine]);

  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let side = "left", timer = 0;
    function start() {
      side = side === "left" ? "right" : "left";
      const seconds = Math.max(2, (path.current?.offsetWidth ?? 0) / walkingSpeed);
      setWalk({ side, seconds });
      setWalking(true);
      engine?.look({ x: side === "right" ? 99_999 : -99_999, y: window.innerHeight - 70 }, seconds);
      engine?.react({ mood: "happy" }, seconds + restSeconds);  // also keeps Ping from falling asleep on the way
      timer = window.setTimeout(() => {
        setWalking(false);
        timer = window.setTimeout(start, restSeconds * 1000);
      }, seconds * 1000);
    }
    timer = window.setTimeout(start, 800);
    return () => window.clearTimeout(timer);
  }, [engine]);

  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let timer = 0;
    function jump() {
      if (engine) engine.react({ act: Math.random() < 0.3 ? "cheer" : "hop" });
      else setJumping(true);
      timer = window.setTimeout(() => { setJumping(false); timer = window.setTimeout(jump, between(3000, 7000)); }, 700);
    }
    timer = window.setTimeout(jump, 2500);
    return () => window.clearTimeout(timer);
  }, [engine]);

  return (
    <div className="login-walkway" aria-hidden="true">
      <div ref={path} className="login-walk" data-side={walk.side} style={{ transitionDuration: `${walk.seconds}s` }}>
        <div className="login-ping" data-walking={walking || undefined} data-jumping={jumping || undefined}>
          <span ref={stage} className="login-ping-stage" />
          {!engine && <img src={idle} width={88} height={72} alt="" />}
        </div>
      </div>
    </div>
  );
}
