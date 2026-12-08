import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { ROOT } from "./comments.mjs";

export const SOURCE_ROOTS = ["apps/web/src", "apps/api/src", "packages/shared/src", "scripts"];
export const CONTRACT_DOC_ROOTS = ["packages/shared/src/"];
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "__pycache__", ".vite"]);

export const toRepoPath = (file) => relative(ROOT, file).split("\\").join("/");
export const allowsContractDocs = (repoPath) => CONTRACT_DOC_ROOTS.some((root) => repoPath.startsWith(root));
export const isSourcePath = (repoPath) => SOURCE_ROOTS.some((root) => repoPath === root || repoPath.startsWith(`${root}/`));

export function walk(dir) {
  if (!existsSync(dir)) return [];
  if (statSync(dir).isFile()) return [dir];
  return readdirSync(dir).flatMap((entry) => (SKIP_DIRS.has(entry) ? [] : walk(join(dir, entry))));
}

export const allSourceFiles = () => SOURCE_ROOTS.flatMap((root) => walk(join(ROOT, root)));
