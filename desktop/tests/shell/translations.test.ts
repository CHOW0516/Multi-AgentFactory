import { expect, it } from "vitest";
import ts from "typescript";
import messages from "../../src/i18n/messages.tsv?raw";

const sources = import.meta.glob<string>("../../src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });
const rows = messages.trim().split("\n").filter((line) => line.trim()).map((line) => line.trimEnd().split("\t"));
const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join();

/** Texts written directly in a t("...") or translate("...") call, also inside a ? : or ?? choice. */
function shownTexts(path: string, source: string): string[] {
  const found: string[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node)) found.push(node.text);
    else if (ts.isConditionalExpression(node)) { collect(node.whenTrue); collect(node.whenFalse); }
    else if (ts.isBinaryExpression(node)) { collect(node.left); collect(node.right); }
    else if (ts.isParenthesizedExpression(node)) collect(node.expression);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)
      && ["t", "translate"].includes(node.expression.text) && node.arguments[0]) collect(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  return found;
}

it("has a Chinese and a Malay text for everything the screens show", () => {
  const translated = new Set(rows.map(([english]) => english));
  const missing = Object.entries(sources).flatMap(([path, source]) => shownTexts(path, source))
    .filter((text) => /[A-Za-z]{2}/.test(text) && !translated.has(text));
  expect([...new Set(missing)]).toEqual([]);
});

it("keeps every translation row complete, with the same placeholders", () => {
  const broken = rows.filter((row) => row.length !== 3 || row.some((text) => !text)
    || row.some((text) => placeholders(text) !== placeholders(row[0])));
  expect(broken).toEqual([]);
});
