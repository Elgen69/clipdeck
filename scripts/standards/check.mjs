import { execSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, resolve } from "node:path";
import { CODE_EXTENSIONS, findComments, ROOT, STYLE_EXTENSIONS } from "./comments.mjs";
import { allowsContractDocs, allSourceFiles, isSourcePath, toRepoPath } from "./rules.mjs";

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1]?.trim() : "");
const strict = args.includes("--strict");
const staged = args.includes("--staged");
const changed = args.includes("--changed");
const json = args.includes("--json");
const quietWarnings = args.includes("--errors-only");
const baseRef = option("--base");
const ignored = new Set(option("--ignore").split(",").map((s) => s.trim()).filter(Boolean));

const WEB_SRC = "apps/web/src/";
const ICON_HOME = "apps/web/src/components/icons.tsx";

function changedFiles() {
  let cmd = "git status --porcelain -uall";
  if (staged) cmd = "git diff --cached --name-only --diff-filter=ACM";
  else if (baseRef) cmd = `git diff --name-only --diff-filter=ACM ${baseRef}...HEAD`;
  const out = execSync(cmd, { cwd: ROOT, encoding: "utf8" });
  return out
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => (staged || baseRef ? line.trim() : line.slice(3).trim()).replace(/^"|"$/g, ""))
    .filter((rel) => isSourcePath(rel) || rel.startsWith("apps/") || rel.startsWith("packages/"))
    .map((rel) => resolve(ROOT, rel))
    .filter((full) => existsSync(full) && statSync(full).isFile());
}

const findings = [];
const report = (severity, rule, file, line, message) => findings.push({ severity, rule, file, line, message });

function checkFile(file) {
  const rel = toRepoPath(file);
  const ext = extname(file).toLowerCase();
  const inSrc = /^(apps\/[^/]+|packages\/[^/]+)\/src\//.test(rel);

  if (inSrc && (ext === ".md" || ext === ".mdx" || ext === ".txt")) {
    report("error", "OUTER_DOCS_ONLY", rel, 1, "Notes and docs never live in src/. Move this to docs/ (decisions go in docs/decisions.md).");
    return;
  }
  if (!CODE_EXTENSIONS.has(ext) && !STYLE_EXTENSIONS.has(ext)) return;
  if (!isSourcePath(rel)) return;

  const text = readFileSync(file, "utf8");
  for (const comment of findComments(text, file, { allowContractDocLines: allowsContractDocs(rel) })) {
    if (comment.allowed) continue;
    report(
      "error",
      STYLE_EXTENSIONS.has(ext) ? "NO_CSS_COMMENTS" : "NO_COMMENTS",
      rel,
      comment.line,
      allowsContractDocs(rel)
        ? "Only one-line /** */ contracts on exported packages/shared symbols may stay. Move the reasoning to docs/decisions.md. Fix: pnpm standards:strip"
        : "No comments in source. Name things clearly, encode the invariant in types or this checker, put decisions in docs/decisions.md. Fix: pnpm standards:strip",
    );
  }
  if (STYLE_EXTENSIONS.has(ext)) return;

  const featureMatch = rel.match(/^apps\/web\/src\/features\/([^/]+)\//);
  const feature = featureMatch?.[1] ?? null;
  const isWebUi = rel.startsWith(WEB_SRC) && ext === ".tsx";

  if (ext === ".tsx" && rel.startsWith(WEB_SRC) && rel !== ICON_HOME) {
    for (const match of text.matchAll(/<svg\b[^>]*>/g)) {
      if (/\bdata-drawing\b/.test(match[0])) continue;
      report("warn", "NO_INLINE_SVG_ICONS", rel, text.slice(0, match.index).split("\n").length, `Icons live in ${ICON_HOME}. Charts and illustrations stay inline with a data-drawing attribute.`);
    }
  }

  text.split(/\r?\n/).forEach((line, idx) => {
    const lineNo = idx + 1;
    if (/:\s*any\b(?!\s+[A-Za-z])|\bas\s+any\b|<an[y]>/.test(line)) {
      report("error", "NO_EXPLICIT_ANY", rel, lineNo, "Explicit `any` is banned. Use `unknown` and narrow, or a typed interface (shared contracts go in packages/shared).");
    }
    if (/@(?:public|private|protected)\b|@returns\s*\{\s*void\s*\}/.test(line)) {
      report("error", "NO_REDUNDANT_JSDOC_TAGS", rel, lineNo, "TypeScript already states visibility and void returns. Drop the tag.");
    }
    if (rel.startsWith(WEB_SRC) && /from\s+["'][^"']*apps\/api|from\s+["']@vpd\/api/.test(line)) {
      report("error", "NO_WEB_TO_API_IMPORTS", rel, lineNo, "apps/web never imports apps/api. Share the type through packages/shared and call the HTTP API via lib/api.ts.");
    }
    if (rel.startsWith("apps/api/src/") && /from\s+["'][^"']*apps\/web|from\s+["']@vpd\/web|from\s+["']react/.test(line)) {
      report("error", "NO_API_TO_WEB_IMPORTS", rel, lineNo, "apps/api never imports UI code. Move the shared piece to packages/shared.");
    }
    if (rel.startsWith("packages/shared/src/") && /from\s+["'](?:react|react-dom|@vpd\/(?:web|api)|\.\.\/\.\.\/apps)/.test(line)) {
      report("error", "PURE_SHARED_BOUNDARY", rel, lineNo, "packages/shared holds framework-free contracts only (types, Zod schemas, adapter interfaces).");
    }
    if (feature) {
      const sibling = line.match(/from\s+["']\.\.\/([^./][^/"']*)\//);
      if (sibling && sibling[1] !== feature) {
        report("warn", "NO_CROSS_FEATURE_IMPORTS", rel, lineNo, `Feature "${feature}" imports sibling feature "${sibling[1]}". Move what both need to apps/web/src/components or apps/web/src/lib.`);
      }
    }
    if (isWebUi && /\b(?:setInterval|requestIdleCallback)\s*\(/.test(line)) {
      report("warn", "NO_RAW_POLLING_IN_UI", rel, lineNo, "Polling belongs in a hook or lib/ module with cleanup, not inline in a component.");
    }
  });
}

const scoped = staged || changed || Boolean(baseRef);
const files = scoped ? changedFiles() : allSourceFiles();
files.forEach(checkFile);

function checkNothingIgnored(paths) {
  if (paths.length === 0) return;
  let out = "";
  try {
    out = execSync("git check-ignore --stdin", { cwd: ROOT, encoding: "utf8", input: paths.join("\n") });
  } catch (err) {
    out = err.status === 1 ? "" : String(err.stdout ?? "");
  }
  for (const rel of out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
    report("error", "NO_IGNORED_SOURCE", rel, 1, "This source file matches .gitignore, so it never reaches the repository. Anchor the ignore pattern to the repo root (e.g. /media/).");
  }
}
if (!scoped) checkNothingIgnored(files.map(toRepoPath));

const visible = findings.filter((f) => !ignored.has(f.rule));
const errors = visible.filter((f) => f.severity === "error");
const warnings = visible.filter((f) => f.severity === "warn");

if (json) {
  console.log(JSON.stringify({ checkedFiles: files.length, errors, warnings }, null, 2));
} else {
  for (const f of quietWarnings ? errors : visible) console.log(`[${f.severity === "error" ? "ERROR" : "WARN "}] ${f.rule} ${f.file}:${f.line} — ${f.message}`);
  const byRule = Object.entries(warnings.reduce((acc, f) => ({ ...acc, [f.rule]: (acc[f.rule] ?? 0) + 1 }), {}));
  const warnSummary = quietWarnings && byRule.length ? ` (${byRule.map(([r, n]) => `${r} ${n}`).join(", ")})` : "";
  console.log(`\nstandards: ${files.length} file(s), ${errors.length} error(s), ${warnings.length} warning(s)${warnSummary}.`);
}

if (errors.length > 0 || (strict && warnings.length > 0)) process.exit(1);
