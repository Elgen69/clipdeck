import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "./comments.mjs";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const noRoute = args.includes("--no-route");
const option = (flag, fallback = "") => (args.includes(flag) && args[args.indexOf(flag) + 1] ? args[args.indexOf(flag) + 1].trim() : fallback);

const name = option("--name");
if (!/^[a-z][a-z0-9-]*$/.test(name)) {
  console.error('Usage: pnpm scaffold:feature --name <kebab-name> [--route <route>] [--title "<Title>"] [--no-route] [--dry-run]');
  process.exit(1);
}

const pascal = name.split("-").map((p) => p[0].toUpperCase() + p.slice(1)).join("");
const route = option("--route", name);
const title = option("--title", name.replace(/-/g, " "));
const component = `${pascal}Page`;
const featureDir = join(ROOT, "apps/web/src/features", name);
const routerPath = join(ROOT, "apps/web/src/lib/router.ts");
const appPath = join(ROOT, "apps/web/src/App.tsx");
const mapPath = join(ROOT, "docs/feature-map.md");

const created = [
  {
    path: join(featureDir, `${component}.tsx`),
    content: `import "./${name}.css";\n\nexport default function ${component}() {\n  return (\n    <div className="page ${name}-page">\n      <h1 className="page-title">${title}</h1>\n    </div>\n  );\n}\n`,
  },
  { path: join(featureDir, `${name}.css`), content: `.${name}-page {\n  display: flex;\n  flex-direction: column;\n  gap: 16px;\n}\n` },
];

const conflicts = created.filter((f) => existsSync(f.path));
if (conflicts.length) {
  console.error("Refusing to overwrite:\n" + conflicts.map((c) => `  - ${c.path}`).join("\n"));
  process.exit(1);
}

const edits = [];
const edit = (path, label, transform) => {
  const before = readFileSync(path, "utf8");
  const after = transform(before);
  if (after === null) {
    console.error(`Could not find the anchor for ${label} in ${path}. Register it by hand.`);
    process.exitCode = 1;
    return;
  }
  edits.push({ path, label, content: after });
};

if (!noRoute) {
  edit(routerPath, "Route union and NAMES", (text) => {
    if (text.includes(`"${route}"`)) return null;
    const union = /(name:\s*"save")/;
    const names = /(const NAMES = new Set<Route\["name"\]>\(\[)/;
    if (!union.test(text) || !names.test(text)) return null;
    return text.replace(union, `$1 | "${route}"`).replace(names, `$1"${route}", `);
  });
  edit(appPath, "import and switch case", (text) => {
    const lastImport = text.lastIndexOf("\nimport ");
    const defaultCase = text.indexOf("    default:");
    if (lastImport === -1 || defaultCase === -1) return null;
    const importEnd = text.indexOf("\n", lastImport + 1);
    const withCase = `${text.slice(0, defaultCase)}    case "${route}":\n      page = <${component} />;\n      break;\n${text.slice(defaultCase)}`;
    return `${withCase.slice(0, importEnd + 1)}import ${component} from "./features/${name}/${component}";\n${withCase.slice(importEnd + 1)}`;
  });
}

if (existsSync(mapPath)) {
  edit(mapPath, "feature map row", (text) => `${text.trimEnd()}\n| \`#/${noRoute ? "—" : route}\` | ${title} | \`features/${name}/${component}.tsx\` | scaffolded |\n`);
}

for (const file of [...created, ...edits]) {
  if (dryRun) { console.log(`[dry-run] ${existsSync(file.path) ? "edit  " : "create"} ${file.path}`); continue; }
  mkdirSync(dirname(file.path), { recursive: true });
  writeFileSync(file.path, file.content, "utf8");
  console.log(`${file.label ? "edited " : "created"} ${file.path}`);
}

if (!dryRun) {
  console.log(`\nNext: add a Sidebar entry in apps/web/src/components/Sidebar.tsx if "${route}" needs one, fill in its row in docs/feature-map.md, then run pnpm verify.`);
}
