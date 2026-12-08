// `pnpm verify`: the one command to run before calling work done. typecheck → smoke → web build.
import { runInherit } from "./lib.mjs";

const steps = [
  ["typecheck", "pnpm", ["-r", "typecheck"]],
  ["smoke", "node", ["scripts/smoke.mjs"]],
  ["web build", "pnpm", ["--filter", "@vpd/web", "exec", "vite", "build", "--logLevel", "warn"]],
];

for (const [name, cmd, args] of steps) {
  console.log(`\n── ${name} ──`);
  const code = await runInherit(cmd, args);
  if (code !== 0) {
    console.log(`\nverify failed at: ${name}`);
    process.exit(code);
  }
}
console.log("\nverify ok.");
