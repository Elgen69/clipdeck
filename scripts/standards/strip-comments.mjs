import { readFileSync, writeFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { CODE_EXTENSIONS, findComments, STYLE_EXTENSIONS, stripComments } from "./comments.mjs";
import { allowsContractDocs, allSourceFiles, toRepoPath, walk } from "./rules.mjs";

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const write = args.includes("--write");
const dumpPath = option("--dump");
const target = option("--target");

const DECISION = /decid|never|must|because|limit|cap\b|quota|security|privacy|legal|timeout|fallback|why\b|instead of|on purpose|deliberate|do not|don't|only\b|workaround|browser|chrome|safari|firefox|spec\b|rfc/i;

const files = (target ? walk(resolve(process.cwd(), target)) : allSourceFiles()).filter((f) => {
  const ext = extname(f).toLowerCase();
  return CODE_EXTENSIONS.has(ext) || STYLE_EXTENSIONS.has(ext);
});

const report = [];
let total = 0;
let touched = 0;

for (const file of files) {
  const rel = toRepoPath(file);
  const options = { allowContractDocLines: allowsContractDocs(rel) };
  const text = readFileSync(file, "utf8");
  const removable = findComments(text, file, options).filter((c) => !c.allowed);
  if (removable.length === 0) continue;
  total += removable.length;
  touched++;
  const flagged = removable.filter((c) => c.body.includes("\n") || DECISION.test(c.body));
  if (flagged.length) report.push(`## ${rel}\n\n` + flagged.map((c) => `- L${c.line}\n\n\`\`\`\n${c.body}\n\`\`\``).join("\n\n"));
  if (write) writeFileSync(file, stripComments(text, file, options).text);
}

if (dumpPath) writeFileSync(dumpPath, `# Comment dump\n\n${report.join("\n\n")}\n`);
console.log(`${files.length} files scanned, ${total} comments in ${touched} files ${write ? "removed" : "found"}, ${report.length} files with decision-like blocks${dumpPath ? ` (dumped to ${dumpPath})` : ""}.`);
if (!write) console.log("Dry run. Pass --write to strip, --dump <file> to save decision-like blocks for docs/decisions.md first.");
