// Shared helpers for repo scripts. Plain Node, no dependencies.
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const isWin = process.platform === "win32";

const color = (code) => (s) => (process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s);
export const green = color(32);
export const red = color(31);
export const yellow = color(33);
export const dim = color(2);

/** Runs a command synchronously; returns { ok, code, out }. Never throws. */
/** On Windows, .cmd shims (pnpm) need a shell; pass one joined string so Node doesn't warn (DEP0190). */
const viaShell = (cmd, args) => [[cmd, ...args].map((a) => (/[\s"&|<>^]/.test(a) ? `"${a}"` : a)).join(" "), []];

export function sh(cmd, args = [], opts = {}) {
  const shell = isWin && opts.shell !== false;
  const [c, a] = shell ? viaShell(cmd, args) : [cmd, args];
  const res = spawnSync(c, a, { encoding: "utf8", cwd: ROOT, ...opts, shell });
  return { ok: res.status === 0, code: res.status, out: `${res.stdout ?? ""}${res.stderr ?? ""}`.trim() };
}

/** Runs a command with inherited stdio; resolves to exit code. */
export function runInherit(cmd, args = [], opts = {}) {
  return new Promise((resolve) => {
    const [c, a] = isWin ? viaShell(cmd, args) : [cmd, args];
    const child = spawn(c, a, { stdio: "inherit", shell: isWin, cwd: ROOT, ...opts });
    child.on("close", (code) => resolve(code ?? 1));
    child.on("error", () => resolve(1));
  });
}

let failures = 0;
export function check(name, ok, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? green("✓") : red("✗")} ${name}${detail ? dim(`  ${detail}`) : ""}`);
  return ok;
}
export const failed = () => failures;
