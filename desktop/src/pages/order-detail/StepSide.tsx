// What stands beside a step's decision: its 3D object with the order's own data on it, or the real file.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { OrderDetail, StageKey } from "../../api/types";
import { fileQuery, PdfViewer } from "../../components/PdfViewer";
import { useText } from "../../i18n/locale";
import { canDraw3D, CLOSER, SolidPicture } from "../../solid/SolidPicture";
import type { OrderFacts, SheetFacts } from "../../solid/step-objects";
import type { BuildItem } from "../../solid/studio";
import { STAGE_KEYS, STAGE_LABELS } from "./OrderProgress";
import { drawingSheet, type ShownDrawing } from "./po-sheet";

export type SideView = "picture" | "drawing" | "po";
const VIEW_LABELS: Record<SideView, string> = { picture: "3D picture", drawing: "Drawing file", po: "PO file" };

/** `sheet` is null while the fields are still loading. */
export interface StepFacts extends Omit<OrderFacts, "sheet"> { sheet: SheetFacts | null }
interface Paper { key: string; sheet: SheetFacts | null; file?: Blob | null }

/** How high the paper of a clipboard gets on this screen, close up. Follows the height in order-progress.css. */
function paperPixels(): number {
  const shown = Math.min(680, Math.max(400, window.innerHeight - 370)) * 0.87;
  return Math.ceil((1.35 * shown * CLOSER * Math.min(window.devicePixelRatio, 2)) / 128) * 128;
}

/** `contents` is the same for the same picture, so a picture that was drawn before is used again. */
function pictureOf(stage: StageKey, facts: StepFacts, paper: Paper): { contents: string | null; build: BuildItem } {
  if (stage === "po_review" || stage === "designing") {
    const pixels = paperPixels();
    return {
      contents: paper.sheet && `${pixels} ${paper.file ? paper.key : JSON.stringify(paper.sheet)}`,
      build: async () => {
        const [{ clipboard }, page] = await Promise.all([
          import("../../solid/step-objects"),
          paper.file ? createImageBitmap(paper.file).catch(() => null) : null, // a damaged picture: the data still shows
          document.fonts.ready,
        ]);
        const item = clipboard(page ?? paper.sheet!, pixels);
        page?.close();
        return item;
      },
    };
  }
  const used = { materials: "", schedule: `${facts.finishDate} ${facts.today} ${facts.language}`, production: `${facts.orderNumber} ${facts.quantityText}` }[stage];
  return {
    contents: `${stage} ${used}`,
    build: () => import("../../solid/step-objects").then(({ stepObject }) => stepObject(stage, { ...facts, sheet: paper.sheet! })),
  };
}

/** The file itself when it is a picture, or the first page of a PDF, for the paper of the clipboard. */
function usePictureFile(path: string | null) {
  return useQuery({
    queryKey: ["file-picture", path], enabled: canDraw3D && path !== null, staleTime: Infinity, gcTime: 60_000, retry: false,
    queryFn: async ({ client }) => {
      const file = await client.fetchQuery(fileQuery(path!));
      if (/^image\/(png|jpeg|webp)$/i.test(file.type)) return file;
      if (!/^application\/pdf$/i.test(file.type)) return null;
      const { firstPageOf } = await import("../../components/pdf-page");
      return firstPageOf(file).catch(() => null); // a damaged or locked PDF: the sheet filled in from the data stays
    },
  });
}

/** Builds the pictures of the other steps while the computer has nothing to do, so a press on the line shows them at once. */
export function useStepPicturesReady(facts: StepFacts | undefined) {
  const latest = useRef(facts);
  latest.current = facts;
  const ready = Boolean(facts?.sheet);
  useEffect(() => {
    if (!ready || !canDraw3D) return;
    let left = false;
    let leave = () => {};
    const idle = () => new Promise<void>((resolve) => window.requestIdleCallback(() => resolve(), { timeout: 3000 }));
    void (async () => {
      const { enterStudio, prepare } = await import("../../solid/studio");
      if (left) return;
      leave = enterStudio();
      for (const stage of STAGE_KEYS) {
        await idle();
        if (left) return;
        const { contents, build } = pictureOf(stage, latest.current!, { key: "", sheet: latest.current!.sheet });
        if (contents) await prepare(contents, build);
      }
    })().catch(() => {}); // the picture itself tells when 3D does not work
    return () => { left = true; leave(); };
  }, [ready]);
}

export function StepSide({ stage, order, facts, poPath = null, drawing = null, view = "picture", onView }: {
  stage: StageKey; order: OrderDetail; facts?: StepFacts; poPath?: string | null; drawing?: ShownDrawing | null;
  view?: SideView; onView?: (view: SideView) => void;
}) {
  const t = useText();
  const onPaper = stage === "po_review" || stage === "designing";
  const shownDrawing = stage === "designing" ? drawing : null;
  const path = !onPaper ? null : shownDrawing?.path ?? poPath;
  const file = usePictureFile(path);
  const views = ([facts && canDraw3D && "picture", shownDrawing && "drawing", poPath && "po"] as const).filter((entry) => entry);
  const shown = views.find((entry) => entry === view) ?? views[0];
  if (!facts && !onPaper || !views.length) return null;
  const picture = facts && pictureOf(stage, facts, {
    key: `${path} ${file.dataUpdatedAt}`, file: file.data, sheet: shownDrawing ? drawingSheet(shownDrawing, order, t) : facts.sheet,
  });
  const solid = picture ? <SolidPicture label={t("{stage} in 3D", { stage: t(STAGE_LABELS[stage]) })} {...picture} /> : null;
  if (!onPaper) return solid;
  return (
    <div className="step-side">
      {shown === "picture" ? solid : shown === "drawing"
        ? <PdfViewer path={shownDrawing!.path} title={shownDrawing!.name} />
        : <PdfViewer path={poPath} title={`PO ${order.po_number ?? ""}`} />}
      {views.length > 1 ? (
        <div className="stage-history-toggle" role="group" aria-label={t("What to show here")}>
          {views.map((entry) => entry ? (
            <button key={entry} type="button" aria-pressed={shown === entry} onClick={() => onView?.(entry)}>{t(VIEW_LABELS[entry])}</button>
          ) : null)}
        </div>
      ) : null}
      {shown === "picture" && views.length > 1 && !file.data
        ? <p className="step-side-note">{t("Filled in from this order's data. Open the file to see the original.")}</p> : null}
    </div>
  );
}
