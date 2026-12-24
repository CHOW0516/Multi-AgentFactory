// The thing each guide is about, drawn as it looks on a desk or in the factory.
import type { ReactNode } from "react";
import type { GuidePicture } from "./guides";

/** Written lines on a paper: [x, y, length]. */
function Writing({ lines }: { lines: [number, number, number][] }) {
  return <path className="drawing-writing" d={lines.map(([x, y, length]) => `M${x} ${y}h${length}`).join("")} />;
}

function PurchaseOrder({ children }: { children?: ReactNode }) {
  return <>
    <path className="drawing-paper" d="M86 14H190L216 40V196H86Z" />
    <path className="drawing-fold" d="M190 14V40H216Z" />
    <text className="drawing-title" x="100" y="42">PO</text>
    <Writing lines={[[100, 56, 52], [100, 66, 38]]} />
    {children}
    <path className="drawing-line" d="M100 84H202V152H100ZM100 101H202M100 118H202M100 135H202M150 84V152M178 84V152" />
    <Writing lines={[[106, 93, 30], [156, 93, 14], [184, 93, 12], [106, 110, 36], [156, 110, 10], [184, 110, 12], [106, 127, 26], [156, 127, 14], [184, 127, 12], [162, 170, 40], [172, 180, 30]]} />
  </>;
}

function Pencil({ x, y }: { x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(-42)`}>
      <path className="drawing-metal" d="M12 -6H92V6H12Z" style={{ fill: "#e0a63a" }} />
      <path className="drawing-line" d="M12 -2H92M12 2H92" />
      <path className="drawing-metal" d="M12 -6L0 0L12 6Z" style={{ fill: "#f0dcc0" }} />
      <path d="M4 -2L0 0L4 2Z" fill="#334155" />
      <path className="drawing-metal" d="M92 -6H100V6H92Z" />
      <path className="drawing-metal" d="M100 -6H108Q111 0 108 6H100Z" style={{ fill: "#d98c8c" }} />
    </g>
  );
}

/** A steel bar lying on the rack, seen from its cut end. */
function Bar({ y, length, missing }: { y: number; length: number; missing?: boolean }) {
  return (
    <g className={missing ? "drawing-missing" : "drawing-metal"}>
      <path d={`M44 ${y}H${44 + length}A7 14 0 0 1 ${44 + length} ${y + 28}H44A7 14 0 0 1 44 ${y}Z`} />
      <ellipse cx={44 + length} cy={y + 14} rx={7} ry={14} className={missing ? undefined : "drawing-metal-light"} />
      {missing ? null : <path className="drawing-shine" d={`M46 ${y + 8}H${36 + length}`} />}
    </g>
  );
}

function Nut({ x, y }: { x: number; y: number }) {
  const corners = Array.from({ length: 6 }, (_, corner) =>
    `${x + 15 * Math.cos((corner * Math.PI) / 3)},${y + 15 * Math.sin((corner * Math.PI) / 3)}`).join(" ");
  return <g className="drawing-metal"><polygon points={corners} /><circle cx={x} cy={y} r={7.5} className="drawing-hole" /></g>;
}

const DRAWINGS: Record<GuidePicture, ReactNode> = {
  // A PO dropped into the in-tray.
  order: <>
    <path className="drawing-metal-dark" d="M52 128H250L270 168H32Z" />
    <PurchaseOrder />
    <path className="drawing-metal" d="M32 168H270V206H32Z" />
    <path className="drawing-metal-light" d="M118 178H184V194H118Z" />
  </>,
  // The same PO with one row marked, and the pencil that corrects it.
  check: <>
    <PurchaseOrder><path className="drawing-marker" d="M96 102H206V117H96Z" /></PurchaseOrder>
    <Pencil x={196} y={112} />
  </>,
  // A workshop drawing: front view, side view, sizes and title block.
  design: <>
    <path className="drawing-paper" d="M22 18H298V202H22Z" />
    <path className="drawing-line" d="M30 26H290V194H30ZM202 164H290M202 179H290M202 164V194M246 164V194" />
    <path className="drawing-ink" d="M62 70H172V104H134V138H62Z" />
    <circle className="drawing-ink" cx="84" cy="92" r="10" /><circle className="drawing-ink" cx="152" cy="87" r="6" />
    <path className="drawing-axis" d="M68 92H100M84 76V108M142 87H162M152 77V97" />
    <path className="drawing-ink" d="M218 70H242V138H218Z" /><path className="drawing-axis" d="M212 92H248" />
    <path className="drawing-size" d="M62 64V46M172 64V46M62 51H172M56 70H40M56 138H40M45 70V138M218 64V46M242 64V46M218 51H242" />
    <path className="drawing-arrow" d="M62 51l8 -3v6ZM172 51l-8 -3v6ZM45 70l-3 8h6ZM45 138l-3 -8h6Z" />
    <text className="drawing-number" x="108" y="46">110</text><text className="drawing-number" x="224" y="44">24</text>
    <text className="drawing-number" transform="translate(41 110) rotate(-90)">68</text>
    <Writing lines={[[208, 172, 30], [252, 172, 24], [208, 187, 24], [252, 187, 30]]} />
  </>,
  // The week on the wall: jobs as bars, and the promised day in red.
  plan: <>
    <path className="drawing-paper" d="M22 26H298V198H22Z" />
    <path className="drawing-metal" d="M22 26H298V46H22Z" />
    <path className="drawing-line" d="M78 46V198M114 46V198M150 46V198M186 46V198M222 46V198M258 46V198M22 84H298M22 122H298M22 160H298" />
    <Writing lines={[[32, 66, 32], [32, 104, 26], [32, 142, 34], [32, 180, 28]]} />
    <path className="drawing-metal" d="M78 56H142V74H78ZM114 94H180V112H114ZM150 132H222V150H150Z" />
    <path className="drawing-job" d="M150 56H198V74H150ZM186 94H234V112H186ZM222 170H252V188H222Z" />
    <path className="drawing-due" d="M258 40V204" /><path className="drawing-due-flag" d="M258 14H286L279 23L286 32H258Z" /><path className="drawing-due" d="M258 14V46" />
  </>,
  // The letter coming out of its envelope.
  reply: <>
    <path className="drawing-metal-dark" d="M50 104L160 34L270 104Z" />
    <path className="drawing-paper" d="M76 26H244V160H76Z" />
    <Writing lines={[[92, 48, 44], [92, 66, 136], [92, 78, 128], [92, 90, 134], [92, 102, 70]]} />
    <path className="drawing-envelope" d="M50 104L160 172L270 104V204H50Z" />
    <path className="drawing-line" d="M50 204L132 154M270 204L188 154" />
  </>,
  // The bar rack with one place empty.
  material: <>
    <path className="drawing-metal-dark" d="M70 20H82V206H70ZM218 20H230V206H218Z" />
    <Bar y={34} length={226} /><Bar y={80} length={226} missing /><Bar y={126} length={150} />
    <path className="drawing-metal" d="M62 62H90V69H62ZM210 62H238V69H210ZM62 108H90V115H62ZM210 108H238V115H210ZM62 154H90V161H62ZM210 154H238V161H210Z" />
    <path className="drawing-metal" d="M54 200H98V208H54ZM202 200H246V208H202Z" />
  </>,
  // Nuts in the bin, counted in fives on the paper.
  count: <>
    <path className="drawing-metal-dark" d="M30 60H176L188 40H42Z" /><path className="drawing-metal-light" d="M30 60H176V184H30Z" />
    {[0, 1, 2].flatMap((row) => [0, 1, 2, 3].map((column) => <Nut key={`${row}${column}`} x={52 + column * 34} y={86 + row * 37} />))}
    <path className="drawing-paper" d="M206 48H296V188H206Z" />
    <path className="drawing-ink" d="M220 72V94M228 72V94M236 72V94M244 72V94M216 90L248 76M262 72V94M270 72V94M278 72V94M286 72V94M258 90L290 76M220 112V134M228 112V134" />
    <Writing lines={[[218, 60, 34], [218, 156, 64], [218, 168, 46]]} />
  </>,
  // A milling machine standing still with its red lamp on.
  machine: <>
    <path className="drawing-metal" d="M54 58H240V196H54Z" /><path className="drawing-metal-light" d="M54 58L72 44H258L240 58Z" /><path className="drawing-metal-dark" d="M240 58L258 44V182L240 196Z" />
    <path className="drawing-window" d="M70 76H176V150H70Z" />
    <path className="drawing-metal" d="M112 76H134V98H112ZM117 98H129V108H117Z" /><path d="M123 108V120" className="drawing-ink" />
    <path className="drawing-metal-light" d="M84 134H162V142H84ZM100 120H146V134H100Z" />
    <path className="drawing-line" d="M123 76V150M70 166H176M64 178H230" />
    <path className="drawing-metal-light" d="M190 76H228V128H190Z" /><path className="drawing-window" d="M195 82H223V102H195Z" />
    <path className="drawing-line" d="M196 110H202M206 110H212M216 110H222M196 119H202M206 119H212M216 119H222" />
    <path className="drawing-metal-dark" d="M216 34H220V50H216Z" /><path className="drawing-stop" d="M211 12H225V34H211Z" />
    <path className="drawing-metal-dark" d="M62 196H82V206H62ZM212 196H232V206H212Z" />
  </>,
  // One folder pulled up out of the drawer.
  find: <>
    <path className="drawing-metal-dark" d="M44 110L62 84H258L276 110Z" />
    <path className="drawing-paper" d="M72 82H248V130H72Z" /><path className="drawing-paper" d="M66 92H254V130H66Z" />
    <path className="drawing-folder" d="M84 34H136L144 44H240V130H84Z" />
    <path className="drawing-paper" d="M94 54H164V72H94Z" /><Writing lines={[[100, 63, 46]]} />
    <path className="drawing-paper" d="M58 102H262V130H58Z" />
    <path className="drawing-metal" d="M44 110H276V204H44Z" /><path className="drawing-metal-light" d="M128 128H192V146H128Z" />
    <path className="drawing-metal-dark" d="M134 166H186V174H134Z" />
  </>,
  // A question on a note, stuck to the edge of the screen.
  ping: <>
    <path className="drawing-metal-dark" d="M36 24H252V164H36Z" /><path className="drawing-window" d="M46 34H242V154H46Z" />
    <path className="drawing-metal" d="M132 164H156V188H132ZM104 188H184V198H104Z" />
    <path className="drawing-line drawing-on-glass" d="M60 54H140M60 68H118M126 122H226M150 136H226" />
    <g transform="rotate(5 236 104)"><path className="drawing-note" d="M196 62H282V148H196Z" /><text className="drawing-question" x="239" y="124">?</text></g>
  </>,
};

export function GuideDrawing({ picture }: { picture: GuidePicture }) {
  return <svg className="guide-drawing" viewBox="0 0 320 214" aria-hidden="true">{DRAWINGS[picture]}</svg>;
}
