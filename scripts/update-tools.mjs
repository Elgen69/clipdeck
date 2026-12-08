// `pnpm tools:update`: upgrades yt-dlp (+ curl_cffi) the right way for how it's installed.
// Sites change often; most "it stopped downloading" problems are fixed by this.
import { runInherit, sh } from "./lib.mjs";

const pip = sh("python", ["-m", "pip", "show", "yt-dlp"]);
let code;
if (pip.ok) {
  console.log("yt-dlp is pip-installed → upgrading with pip");
  code = await runInherit("python", ["-m", "pip", "install", "-U", "yt-dlp[default]", "curl_cffi"]);
} else {
  console.log("yt-dlp is a standalone binary → self-update");
  code = await runInherit("yt-dlp", ["-U"]);
}
console.log(sh("yt-dlp", ["--version"], { shell: false }).out);
process.exit(code);
