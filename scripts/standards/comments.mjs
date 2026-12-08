import { createRequire } from "node:module";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ts = createRequire(resolve(ROOT, "package.json"))("typescript");

const DIRECTIVE = /eslint-(?:disable|enable)|@ts-(?:expect-error|ignore|nocheck)|^\/\/\/\s*<reference|webpack[A-Z]\w*|#__PURE__|@vite-ignore|istanbul ignore|^#!/;

export const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
export const STYLE_EXTENSIONS = new Set([".css", ".scss"]);

function scriptKind(fileName) {
  const ext = extname(fileName).toLowerCase();
  if (ext === ".tsx") return ts.ScriptKind.TSX;
  if (ext === ".jsx") return ts.ScriptKind.JSX;
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function lineOf(text, pos) {
  let line = 1;
  for (let i = 0; i < pos; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function cssComments(text) {
  const found = [];
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      const end = close === -1 ? text.length : close + 2;
      found.push({ start: i, end, body: text.slice(i, end), kind: "block", jsx: null, allowed: false, line: lineOf(text, i) });
      i = end - 1;
    }
  }
  return found;
}

export function findComments(text, fileName, { allowContractDocLines = false } = {}) {
  if (STYLE_EXTENSIONS.has(extname(fileName).toLowerCase())) return cssComments(text);
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKind(fileName));
  const seen = new Map();
  const jsxOnly = [];

  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.JsxText || node.kind === ts.SyntaxKind.JsxTextAllWhiteSpaces) return;
    if (node.kind === ts.SyntaxKind.JsxExpression && !node.expression) jsxOnly.push({ start: node.getStart(source), end: node.getEnd() });
    for (const range of ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []) if (!seen.has(range.pos)) seen.set(range.pos, range);
    for (const range of ts.getTrailingCommentRanges(text, node.getEnd()) ?? []) if (!seen.has(range.pos)) seen.set(range.pos, range);
    node.getChildren(source).forEach(visit);
  };
  visit(source);

  return [...seen.values()]
    .sort((a, b) => a.pos - b.pos)
    .map((range) => {
      const body = text.slice(range.pos, range.end);
      const jsx = jsxOnly.find((j) => j.start <= range.pos && range.end <= j.end) ?? null;
      const singleLineDoc = /^\/\*\*[^\n]*\*\/$/.test(body);
      const exported = /^\s*export\b/.test(text.slice(range.end));
      const allowed = DIRECTIVE.test(body) || (allowContractDocLines && singleLineDoc && exported);
      const kind = jsx ? "jsx" : range.kind === ts.SyntaxKind.SingleLineCommentTrivia ? "line" : "block";
      return { start: range.pos, end: range.end, body, kind, jsx, allowed, line: lineOf(text, range.pos) };
    });
}

const SUMMARY_MAX = 120;

function contractSummary(comment, text) {
  if (comment.kind !== "block" || !comment.body.startsWith("/**") || !comment.body.includes("\n")) return null;
  if (!/^\s*export\b/.test(text.slice(comment.end))) return null;
  const prose = comment.body
    .replace(/^\/\*\*|\*\/$/g, "")
    .split("\n")
    .map((line) => line.replace(/^\s*\*\s?/, "").trim());
  const lead = [];
  for (const line of prose) {
    if (line.startsWith("@")) break;
    if (!line) { if (lead.length) break; continue; }
    lead.push(line);
  }
  const paragraph = lead.join(" ");
  const sentence = (paragraph.match(/^.*?[.!?](?=\s|$)/) ?? [paragraph])[0].trim();
  if (!sentence || sentence.length > SUMMARY_MAX || /\bTODO\b|—\s*$/.test(sentence)) return null;
  return `/** ${sentence.replace(/\*\//g, "")} */`;
}

export function stripComments(text, fileName, options) {
  const all = findComments(text, fileName, options);
  const comments = all.filter((c) => !c.allowed);
  const cuts = [];
  for (const c of comments) {
    const summary = options?.allowContractDocLines ? contractSummary(c, text) : null;
    if (summary) { cuts.push([c.start, c.end, summary]); continue; }
    if (c.jsx) {
      const inner = text.slice(c.jsx.start + 1, c.jsx.end - 1);
      const others = all.filter((o) => o.start >= c.jsx.start && o.end <= c.jsx.end);
      const onlyRemovable = others.every((o) => !o.allowed) && inner.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "").trim() === "";
      if (onlyRemovable) { cuts.push([c.jsx.start, c.jsx.end]); continue; }
    }
    cuts.push([c.start, c.end]);
  }
  const merged = [];
  for (const cut of cuts.sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && cut[0] <= last[1] && !last[2] && !cut[2]) last[1] = Math.max(last[1], cut[1]);
    else merged.push([...cut]);
  }
  let out = text;
  for (let i = merged.length - 1; i >= 0; i--) {
    if (merged[i][2]) {
      out = out.slice(0, merged[i][0]) + merged[i][2] + out.slice(merged[i][1]);
      continue;
    }
    let [start, end] = merged[i];
    const lineStart = out.lastIndexOf("\n", start - 1) + 1;
    let lineEnd = out.indexOf("\n", end);
    if (lineEnd === -1) lineEnd = out.length;
    const before = out.slice(lineStart, start);
    const after = out.slice(end, lineEnd);
    if (before.trim() === "" && after.trim() === "") {
      start = lineStart;
      end = lineEnd < out.length ? lineEnd + 1 : lineEnd;
      const prevStart = out.lastIndexOf("\n", start - 2) + 1;
      const prevBlank = start === 0 || out.slice(prevStart, start).trim() === "";
      const nextEnd = out.indexOf("\n", end);
      const nextBlank = nextEnd !== -1 && out.slice(end, nextEnd).trim() === "";
      if (prevBlank && nextBlank) end = nextEnd + 1;
    } else if (after.trim() === "" || after.trim() === "\r") {
      while (start > lineStart && /[ \t]/.test(out[start - 1])) start--;
      end = out[lineEnd - 1] === "\r" ? lineEnd - 1 : lineEnd;
    }
    out = out.slice(0, start) + out.slice(end);
  }
  return { text: out.replace(/^\s*\n/, ""), removed: comments };
}
