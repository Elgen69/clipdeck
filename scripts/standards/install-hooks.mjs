import { execSync } from "node:child_process";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./comments.mjs";

const hook = join(ROOT, ".githooks", "pre-commit");
if (!existsSync(join(ROOT, ".git")) || !existsSync(hook)) process.exit(0);

execSync("git config core.hooksPath .githooks", { cwd: ROOT, stdio: "ignore" });
try {
  chmodSync(hook, 0o755);
} catch {
  process.exitCode = 0;
}
console.log("git hooks installed: .githooks/pre-commit runs the standards check on staged files.");
