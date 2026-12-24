// Material codes name the alloy and the stock size: AL6061-RD-20 is a 6061 round bar of 20 mm diameter,
// AL6061-PL-10 a 10 mm plate, SPCC-SH-1.2 a 1.2 mm sheet. Codes of any other form (screws, coatings) say neither.
const STOCK_CODE = /^(.+)-(RD|PL|SH)-(\d+(?:\.\d+)?)$/i;

/** Grade and size as the material code states them. A plate or sheet code gives only the thickness. */
export function specificationFromCode(code: string): { grade: string; size: string } {
  const match = STOCK_CODE.exec(code.trim());
  if (!match) return { grade: "", size: "" };
  const [, alloy, form, dimension] = match;
  return {
    grade: alloy.split("-").pop()!.replace(/^(?:AL|SS)(?=\d)/i, ""),
    size: form.toUpperCase() === "RD" ? dimension : `x x ${dimension}`,
  };
}

/** Round bar has one size, its diameter. A size saved as L x W x T keeps its three boxes. */
export function isDiameter(code: string, size: string): boolean {
  return STOCK_CODE.exec(code.trim())?.[2].toUpperCase() === "RD" && !/[x×*]/i.test(size);
}

/** The size for reading: "Ø20 mm" for round bar, "– × – × 10" when only the thickness is known. */
export function sizeText(code: string, size: string): string {
  if (isDiameter(code, size)) return /^[\d.]+$/.test(size) ? `Ø${size} mm` : size;
  return /^\s*x/i.test(size) ? size.split(/x/i).map((part) => part.trim() || "–").join(" × ") : size;
}
