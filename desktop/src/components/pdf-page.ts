// Draws the first page of a PDF as a picture. The library is large, so it is only fetched when there is a PDF to draw.
const HEIGHT = 1800; // pixels: sharp enough to read on the clipboard
// Copied there by vite.config.ts.
const FILES = new URL(import.meta.env.DEV ? "/node_modules/pdfjs-dist/" : "./pdfjs/", document.baseURI);

export async function firstPageOf(pdf: Blob): Promise<Blob | null> {
  const [{ getDocument, GlobalWorkerOptions }, { default: worker }] = await Promise.all([
    import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?worker&url")]);
  GlobalWorkerOptions.workerSrc = worker;
  // The library never runs the scripts in a PDF, and forms made with XFA stay off.
  const folder = (name: string) => new URL(`${name}/`, FILES).href;
  const loading = getDocument({
    data: await pdf.arrayBuffer(), enableXfa: false,
    cMapUrl: folder("cmaps"), standardFontDataUrl: folder("standard_fonts"), wasmUrl: folder("wasm"),
  });
  try {
    const page = await (await loading.promise).getPage(1);
    const { height } = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: HEIGHT / height });
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [Math.round(viewport.width), Math.round(viewport.height)];
    await page.render({ canvas, viewport }).promise;
    return await new Promise((resolve) => canvas.toBlob(resolve));
  } finally {
    await loading.destroy();
  }
}
