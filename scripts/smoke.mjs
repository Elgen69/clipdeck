import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check, dim, failed, isWin, ROOT, sh } from "./lib.mjs";

const PORT = 9137;
const BASE = `http://127.0.0.1:${PORT}`;
const online = process.argv.includes("--online");
const onlineUrl = process.argv.find((a) => /^https?:\/\//.test(a)) ?? "https://www.dailymotion.com/video/xc2hhzu";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "vpd-smoke-"));
const mediaDir = path.join(work, "media");
const dataDir = path.join(work, "data");
fs.mkdirSync(mediaDir, { recursive: true });

const templates = JSON.parse(fs.readFileSync(path.join(ROOT, "apps/api/src/media/filename-templates.json"), "utf8"));
const infoJson = path.join(work, "info.json");
fs.writeFileSync(infoJson, JSON.stringify({ id: "abc123", title: "Test Title", extractor: "generic", extractor_key: "Generic", webpage_url: "https://example.com/v", ext: "mp4", width: 640, height: 360, vcodec: "avc1.4d401e", uploader: "someone", url: "https://example.com/v.mp4", format_id: "0", protocol: "https" }));
for (const [kind, styles] of Object.entries(templates).filter(([k]) => !k.startsWith("_"))) {
  for (const [style, tpl] of Object.entries(styles)) {
    const out = sh("yt-dlp", ["--load-info-json", infoJson, "--skip-download", "--no-warnings", "-O", tpl], { shell: false });
    const lastLine = out.out.trim().split("\n").at(-1);
    check(`filename template ${kind}/${style}`, out.ok && out.out.endsWith(".mp4"), out.ok ? out.out : lastLine);
  }
}

const fixture = path.join(mediaDir, "fixture fragmented.mp4");
const gen = sh(
  "ffmpeg",
  ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25:duration=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "frag_keyframe+empty_moov+default_base_moof", fixture],
  { shell: false },
);
if (!check("ffmpeg can generate a test fixture", gen.ok, gen.ok ? "" : gen.out)) process.exit(1);

const tsxCli = path.join(ROOT, "apps/api/node_modules/tsx/dist/cli.mjs");
const api = spawn(process.execPath, [tsxCli, "src/index.ts"], {
  cwd: path.join(ROOT, "apps/api"),
  env: { ...process.env, API_PORT: String(PORT), LOCAL_MEDIA_DIR: mediaDir, DATA_DIR: dataDir, CATALOG_SQLITE_PATH: path.join(dataDir, "catalog.db") },
  stdio: ["ignore", "pipe", "pipe"],
});
let apiLog = "";
api.stdout.on("data", (d) => (apiLog += d));
api.stderr.on("data", (d) => (apiLog += d));

let pub = null;
function stop(code) {
  for (const proc of [api, pub]) {
    if (!proc) continue;
    if (isWin && proc.pid) sh("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { shell: false });
    else proc.kill();
  }
  try {
    fs.rmSync(work, { recursive: true, force: true });
  } catch {}
  process.exit(code);
}

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
const post = (body, headers = {}) =>
  fetch(`${BASE}/`, { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

try {
  if (!check("api boots", await waitReady(), apiLog.split("\n")[0])) stop(1);

  const info = await (await fetch(`${BASE}/`)).json();
  check("GET / instance info shape", typeof info.clipdeck?.version === "string" && Array.isArray(info.clipdeck?.services) && typeof info.clipdeck?.startTime === "string" && typeof info.git?.commit === "string");

  let r = await (await post({})).json();
  check("POST / without url → error.api.link.invalid", r.status === "error" && r.error.code === "error.api.link.invalid", r.error?.code);
  r = await (await post({ url: "not a url" })).json();
  check("POST / bad url → error.api.link.invalid", r.error?.code === "error.api.link.invalid");
  r = await (await post({ url: "https://example.com/v", downloadMode: "video" })).json();
  check("POST / bad enum → error.api.invalid_body", r.error?.code === "error.api.invalid_body");
  r = await (await fetch(`${BASE}/`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{oops" })).json();
  check("POST / malformed json → error.api.invalid_body", r.error?.code === "error.api.invalid_body");
  r = await (await fetch(`${BASE}/session`, { method: "POST" })).json();
  check("POST /session → error.api.auth.not_configured", r.error?.code === "error.api.auth.not_configured");
  check("GET /tunnel unknown id → 404", (await fetch(`${BASE}/tunnel?id=nope&exp=1&sig=x`)).status === 404);

  const pre = await fetch(`${BASE}/`, { method: "OPTIONS" });
  check("CORS preflight", pre.status === 204 && pre.headers.get("access-control-allow-origin") === "*");

  let lib = { items: [] };
  for (let i = 0; i < 20 && lib.items.length === 0; i++) {
    lib = await (await fetch(`${BASE}/api/media`)).json();
    if (!lib.items.length) await new Promise((res) => setTimeout(res, 250));
  }
  const item = lib.items.find((m) => m.filename === "fixture fragmented.mp4");
  check("media dir sync registers dropped files", Boolean(item), `${lib.items.length} item(s)`);
  if (item) {
    check("ffprobe metadata captured", item.width === 320 && item.height === 240 && Math.round(item.durationSec) === 3, `${item.width}x${item.height} ${item.durationSec}s`);
    const full = await fetch(`${BASE}/api/media/${item.id}/stream`);
    check("stream 200 + Accept-Ranges", full.status === 200 && full.headers.get("accept-ranges") === "bytes");
    await full.arrayBuffer();
    const part = await fetch(`${BASE}/api/media/${item.id}/stream`, { headers: { Range: "bytes=0-99" } });
    check("range request → 206 with 100 bytes", part.status === 206 && (await part.arrayBuffer()).byteLength === 100);
    const tail = await fetch(`${BASE}/api/media/${item.id}/stream`, { headers: { Range: "bytes=-10" } });
    const tailBytes = (await tail.arrayBuffer()).byteLength;
    check("suffix range (last 10 bytes)", tail.status === 206 && tailBytes === 10 && tail.headers.get("content-range")?.endsWith(`/${item.sizeBytes}`));
    await fetch(`${BASE}/api/media/${item.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resumeSec: 1.5 }) });
    const again = await (await fetch(`${BASE}/api/media/${item.id}`)).json();
    check("PATCH resumeSec persists", again.resumeSec === 1.5);

    const thumb = await fetch(`${BASE}/api/media/${item.id}/thumb`);
    const thumbBytes = (await thumb.arrayBuffer()).byteLength;
    check("GET /api/media/:id/thumb extracts JPEG frame", thumb.status === 200 && thumb.headers.get("content-type") === "image/jpeg" && thumbBytes > 500, `${thumbBytes} bytes`);

    const vCaps = await (await fetch(`${BASE}/api/voice/capabilities`)).json();
    check("GET /api/voice/capabilities", vCaps.byokSupported === true && typeof vCaps.serverKeyConfigured === "boolean");

    const vSample = await fetch(`${BASE}/api/media/${item.id}/voice-sample`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ startSec: 0, durationSec: 5, cleanLocal: true }),
    });
    const vSampleBytes = (await vSample.arrayBuffer()).byteLength;
    check("POST /api/media/:id/voice-sample extracts clean MP3", vSample.status === 200 && vSample.headers.get("content-type") === "audio/mpeg" && vSampleBytes > 500, `${vSampleBytes} bytes`);

    if (!vCaps.serverKeyConfigured) {
      const vNoKey = await fetch(`${BASE}/api/media/${item.id}/voice-match`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ startSec: 0, durationSec: 5 }),
      });
      const vNoKeyBody = await vNoKey.json();
      check("POST /api/media/:id/voice-match without key → error.voice.missing_key", vNoKey.status === 401 && vNoKeyBody.error?.code === "error.voice.missing_key", vNoKeyBody.error?.code);

      const vAudNoKey = await fetch(`${BASE}/api/voice/audition`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voiceId: "JBFqnCBsd6RMkjVDRZzb", text: "test line" }),
      });
      const vAudNoKeyBody = await vAudNoKey.json();
      check("POST /api/voice/audition without key → error.voice.missing_key", vAudNoKey.status === 401 && vAudNoKeyBody.error?.code === "error.voice.missing_key", vAudNoKeyBody.error?.code);
    }
    const vAudBad = await fetch(`${BASE}/api/voice/audition`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-elevenlabs-key": "sk_test_dummy" },
      body: JSON.stringify({ voiceId: "", text: "" }),
    });
    const vAudBadBody = await vAudBad.json();
    check("POST /api/voice/audition empty body → error.voice.invalid_audition", vAudBad.status === 400 && vAudBadBody.error?.code === "error.voice.invalid_audition", vAudBadBody.error?.code);
    check("GET /api/voice/clips/unknown → 404", (await fetch(`${BASE}/api/voice/clips/nope`)).status === 404);
  }

  const badImport = await fetch(`${BASE}/api/media/import`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", "x-filename": encodeURIComponent("malware.exe") },
    body: Buffer.from("nope"),
  });
  check("POST /api/media/import rejects unsupported extension", badImport.status === 400);

  const impRes = await fetch(`${BASE}/api/media/import`, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "x-filename": encodeURIComponent("my edit clip.mp4"),
      "x-title": encodeURIComponent("Imported Edit Clip"),
      "x-tags": encodeURIComponent("b-roll, drama"),
      "x-notes": encodeURIComponent("hero shot for reel"),
      "x-strip-metadata": "1",
    },
    body: fs.readFileSync(fixture),
  });
  const imported = impRes.status === 201 ? await impRes.json() : null;
  check("POST /api/media/import saves local file with tags, notes & auto-remux", impRes.status === 201 && imported?.title === "Imported Edit Clip" && imported?.tags?.includes("b-roll") && imported?.wasRemuxed === true, imported?.id ?? `HTTP ${impRes.status}`);
  if (imported) {
    const byTag = await (await fetch(`${BASE}/api/media?q=b-roll`)).json();
    check("GET /api/media?q= searches tags and returns quota fields", byTag.items?.some((x) => x.id === imported.id) && typeof byTag.maxItems === "number" && typeof byTag.totalAll === "number", `${byTag.totalAll}/${byTag.maxItems}`);
  }

  const res = await fetch(`${BASE}/api/remux`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", "x-filename": encodeURIComponent("clip.mp4") },
    body: fs.readFileSync(fixture),
  });
  const before = JSON.parse(decodeURIComponent(res.headers.get("x-probe-before") ?? "null"));
  const after = JSON.parse(decodeURIComponent(res.headers.get("x-probe-after") ?? "null"));
  const body = await res.arrayBuffer();
  check("remux: 200 + file", res.status === 200 && body.byteLength > 1000, `${body.byteLength} bytes`);
  check("remux: fragmented before, seekable after", before?.fragmented === true && after?.fragmented === false, `${before?.majorBrand} → ${after?.majorBrand}`);

  const taggedFixture = path.join(work, "tagged.mp4");
  const tagGen = sh(
    "ffmpeg",
    ["-y", "-hide_banner", "-loglevel", "error", "-i", fixture, "-c", "copy", "-metadata", "title=Source Title", "-metadata", "artist=Source Creator", "-metadata", "comment=Source Tracking", taggedFixture],
    { shell: false },
  );
  if (check("ffmpeg can generate a tagged fixture", tagGen.ok)) {
    const stripRes = await fetch(`${BASE}/api/remux`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", "x-filename": encodeURIComponent("tagged.mp4"), "x-strip-metadata": "1" },
      body: fs.readFileSync(taggedFixture),
    });
    const strippedOut = path.join(work, "stripped.mp4");
    fs.writeFileSync(strippedOut, Buffer.from(await stripRes.arrayBuffer()));
    const tagProbe = sh("ffprobe", ["-v", "error", "-show_entries", "format_tags", "-of", "json", strippedOut], { shell: false });
    const tags = JSON.parse(tagProbe.out || "{}").format?.tags ?? {};
    check(
      "remux with x-strip-metadata removes source title/artist/comment",
      stripRes.status === 200 && !tags.title && !tags.artist && !tags.comment,
      Object.keys(tags).join(",") || "clean",
    );
  }

  const jobs = await (await fetch(`${BASE}/api/jobs`)).json();
  check("GET /api/jobs", Array.isArray(jobs.jobs));

  const badPlay = await (
    await fetch(`${BASE}/api/play/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "not-a-url" }),
    })
  ).json();
  check("POST /api/play/resolve bad url → error.api.link.invalid", badPlay.error?.code === "error.api.link.invalid");
  check("GET /api/play/proxy unknown sid → 404", (await fetch(`${BASE}/api/play/proxy?sid=unknown&sig=bad`)).status === 404);

  const sug = await (await fetch(`${BASE}/api/suggestions?title=&platform=local&scope=channel`)).json();
  check("GET /api/suggestions returns deterministic paginated shape", Array.isArray(sug.items) && sug.page === 1 && typeof sug.hasMore === "boolean" && sug.scope === "channel");

  const sEmpty = await fetch(`${BASE}/api/search?q=&source=youtube`);
  check("GET /api/search empty query → 400 error.api.search.empty", sEmpty.status === 400 && (await sEmpty.json()).error?.code === "error.api.search.empty");
  const sBad = await fetch(`${BASE}/api/search?q=cats&source=myspace`);
  check("GET /api/search unknown source → 400 error.api.search.source", sBad.status === 400 && (await sBad.json()).error?.code === "error.api.search.source");
  check("GET /api/search/meta non-tiktok/instagram url → 404", (await fetch(`${BASE}/api/search/meta?url=${encodeURIComponent("https://example.com/video/1")}`)).status === 404);
  const sStatus = await (await fetch(`${BASE}/api/search/status`)).json();
  check("GET /api/search/status lists every rate gate", ["youtube", "tavily", "brave-api", "brave", "ddg", "tiktok-meta", "instagram-meta"].every((g) => typeof sStatus.engines?.[g]?.coolingDownSec === "number") && typeof sStatus.searchApiKey === "boolean" && Array.isArray(sStatus.apis));
  const pStatus = await (await fetch(`${BASE}/api/preview/status`)).json();
  check("GET /api/preview/status shape", typeof pStatus.enabled === "boolean" && typeof pStatus.instagramTestAccount === "boolean");
  check("GET /api/preview non-http url → 400", (await fetch(`${BASE}/api/preview?url=${encodeURIComponent("file:///etc/passwd")}`)).status === 400);

  const caps = await (await fetch(`${BASE}/api/enhance/capabilities`)).json();
  check("enhance capabilities", caps.enabled === true && caps.engines?.find((e) => e.id === "fast")?.available === true, `encoder ${caps.encoder}, gpu scaling ${caps.gpuScaling}`);
  if (item) {
    const enhance = (body) =>
      fetch(`${BASE}/api/media/${item.id}/enhance`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    r = await (await enhance({ engine: "warp" })).json();
    check("enhance bad engine → error.enhance.invalid", r.error?.code === "error.enhance.invalid");

    const waitJob = async (id, ms) => {
      for (let i = 0; i < ms / 250; i++) {
        const j = (await (await fetch(`${BASE}/api/jobs`)).json()).jobs.find((x) => x.id === id);
        if (j && ["done", "error", "cancelled"].includes(j.status)) return j;
        await new Promise((res) => setTimeout(res, 250));
      }
      return null;
    };
    const engines = ["fast", ...(caps.engines.find((e) => e.id === "ai")?.available ? ["ai"] : [])];
    if (engines.length === 1) console.log(dim("  (AI engine not installed: `pnpm tools:upscaler` to test it too)"));
    let hd = null;
    for (const engine of engines) {
      const started = await enhance({ engine, target: "auto" });
      const job = await started.json();
      if (engine === "fast" && started.status === 202) {
        const dup = await (await enhance({ engine, target: "auto" })).json();
        check("enhance duplicate spam blocked → error.enhance.already_running", dup.error?.code === "error.enhance.already_running", dup.error?.code);
      }
      const t0 = Date.now();
      const done = started.status === 202 ? await waitJob(job.id, 180_000) : null;
      const out = done?.mediaId ? await (await fetch(`${BASE}/api/media/${done.mediaId}`)).json() : null;
      hd ??= out;
      check(
        `enhance ${engine}: 320x240 → 1440x1080 with audio`,
        out?.width === 1440 && out?.height === 1080 && Boolean(out?.audioCodec) && Math.round(out?.durationSec) === 3,
        done ? `${done.status} ${done.error ?? ""} ${out ? `${out.width}x${out.height} ${out.audioCodec}` : ""} in ${((Date.now() - t0) / 1000).toFixed(1)}s` : `HTTP ${started.status} ${job.error?.code ?? ""}`,
      );
    }
    if (hd) {
      r = await (await fetch(`${BASE}/api/media/${hd.id}/enhance`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json();
      check("enhance already-HD → error.enhance.not_needed", r.error?.code === "error.enhance.not_needed", r.error?.code);
    }
  }

  {
    const PPORT = PORT + 1;
    const PBASE = `http://127.0.0.1:${PPORT}`;
    const pubMedia = path.join(work, "pub-media");
    fs.mkdirSync(pubMedia, { recursive: true });
    pub = spawn(process.execPath, [tsxCli, "src/index.ts"], {
      cwd: path.join(ROOT, "apps/api"),
      env: {
        ...process.env, APP_MODE: "public", API_PORT: String(PPORT), LOCAL_MEDIA_DIR: pubMedia, DATA_DIR: path.join(work, "pub-data"),
        CATALOG_SQLITE_PATH: path.join(work, "pub-data", "catalog.db"), RATELIMIT_MAX: "3", REMUX_MAX_MB: "1", MIN_FREE_DISK_MB: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    pub.stdout.on("data", (d) => (apiLog += d));
    pub.stderr.on("data", (d) => (apiLog += d));
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      up = await fetch(`${PBASE}/api/health`).then((r) => r.ok, () => false);
      if (!up) await new Promise((res) => setTimeout(res, 250));
    }
    if (check("public: api boots", up)) {
      const pinfo = await (await fetch(`${PBASE}/`)).json();
      check("public: GET / advertises mode", pinfo.vpd?.mode === "public" && pinfo.vpd.library === false && pinfo.vpd.serverEnhance === false && pinfo.vpd.cookies === false);
      const health = await (await fetch(`${PBASE}/api/health`)).json();
      check("public: health hides the media path", health.mode === "public" && !("mediaDir" in health));
      check("public: library endpoints are off", (await fetch(`${PBASE}/api/media`)).status === 404);
      const pcaps = await (await fetch(`${PBASE}/api/enhance/capabilities`)).json();
      check("public: server upscaler is off", pcaps.enabled === false);

      const ppost = (body) =>
        fetch(`${PBASE}/`, { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify(body) });
      let pr = await ppost({ url: "http://127.0.0.1:9000/secret" });
      check("public: loopback link refused (SSRF)", (await pr.json()).error?.code === "error.api.link.invalid");
      check("public: RateLimit headers", pr.headers.get("ratelimit-limit") === "3" && pr.headers.get("ratelimit-remaining") === "2", `${pr.headers.get("ratelimit-limit")}/${pr.headers.get("ratelimit-remaining")}`);
      pr = await ppost({ url: "http://10.1.2.3/v" });
      check("public: private-network link refused (SSRF)", (await pr.json()).error?.code === "error.api.link.invalid");
      pr = await ppost({ url: "http://[::1]/v" });
      await pr.arrayBuffer();
      pr = await ppost({ url: "https://example.com/v" });
      const over = await pr.json();
      check("public: 4th request in the window → 429 error.api.rate_exceeded", pr.status === 429 && over.error?.code === "error.api.rate_exceeded" && Boolean(pr.headers.get("retry-after")));

      const big = await fetch(`${PBASE}/api/remux`, { method: "POST", headers: { "Content-Type": "application/octet-stream", "x-filename": "big.mp4" }, body: Buffer.alloc(2 * 1048576) });
      check("public: remux upload over REMUX_MAX_MB → 413", big.status === 413);
      const pjobs = await (await fetch(`${PBASE}/api/jobs`, { headers: { "x-vpd-client": "abcdefghijklmnop1234" } })).json();
      check("public: job list is scoped to the visitor", Array.isArray(pjobs.jobs) && pjobs.jobs.length === 0);
      const pPlaySsrf = await (
        await fetch(`${PBASE}/api/play/resolve`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: "http://127.0.0.1:9000/api/health" }),
        })
      ).json();
      check("public: direct stream resolve refuses loopback (SSRF)", pPlaySsrf.error?.code === "error.api.link.invalid");
      const pSugSsrf = await (await fetch(`${PBASE}/api/suggestions?url=${encodeURIComponent("http://127.0.0.1:9000/api/health")}&title=test`)).json();
      check("public: suggestions refuses loopback source url (SSRF)", pSugSsrf.error?.code === "error.api.link.invalid");
      check("public: preview refuses loopback url (SSRF)", (await fetch(`${PBASE}/api/preview/prepare?url=${encodeURIComponent("http://127.0.0.1:9000/api/health")}`)).status === 400);
      const pIg = await (await fetch(`${PBASE}/api/preview/status`)).json();
      check("public: instagram test-account cookies are never used", pIg.instagramTestAccount === false);
    }
  }

  if (online) {
    console.log(dim(`\nonline: ${onlineUrl}`));
    const t = await (await post({ url: onlineUrl, videoQuality: "360", downloadMode: "auto" })).json();
    if (check("POST / real url → tunnel", t.status === "tunnel" && t.url.includes("/tunnel?"), t.status === "error" ? t.error.code : t.filename)) {
      const file = await fetch(t.url);
      const size = (await file.arrayBuffer()).byteLength;
      check("GET tunnel streams the finished file", file.status === 200 && size > 10_000, `${(size / 1048576).toFixed(1)} MB`);
      const cd = file.headers.get("content-disposition") ?? "";
      const served = decodeURIComponent(/filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1] ?? "");
      check("POST / filename matches the delivered file", served === t.filename, `${t.filename} vs ${served}`);
      const done = (await (await fetch(`${BASE}/api/jobs`)).json()).jobs[0];
      check("job finished and is in the library", done?.status === "done" && Boolean(done.mediaId), done?.stage);
    }

    const yt = await (await fetch(`${BASE}/api/search?q=${encodeURIComponent("lofi hip hop")}&source=youtube&limit=4`)).json();
    if (check("GET /api/search youtube returns results", yt.items?.length > 0 && yt.items.every((i) => i.url && i.title && i.source === "youtube"), `${yt.items?.length ?? 0} items`)) {
      const ac = new AbortController();
      const pv = await fetch(`${BASE}/api/preview?url=${encodeURIComponent(yt.items[0].url)}`, { signal: ac.signal });
      let got = 0;
      if (pv.ok && pv.body) {
        const reader = pv.body.getReader();
        while (got < 200_000) {
          const { value, done } = await reader.read();
          if (done) break;
          got += value.byteLength;
        }
        ac.abort();
      }
      check("GET /api/preview streams fragmented MP4", pv.status === 200 && pv.headers.get("content-type") === "video/mp4" && got >= 200_000, `${got} bytes`);

      const play = await (
        await fetch(`${BASE}/api/play/resolve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: yt.items[0].url }) })
      ).json();
      if (check("POST /api/play/resolve youtube (no combined format) → HLS master", Boolean(play.playbackUrl) && play.isHls === true, play.error?.code)) {
        const master = (await (await fetch(play.playbackUrl)).text()).split("\n");
        const variantUrl = master[master.findIndex((l) => l.startsWith("#EXT-X-STREAM-INF")) + 1];
        const variant = (await (await fetch(variantUrl)).text()).split("\n");
        const segUrl = variant.find((l) => l.startsWith("http"));
        const seg = Buffer.from(await (await fetch(segUrl)).arrayBuffer());
        const isTs = seg[0] === 0x47 && seg[188] === 0x47;
        const isMp4 = ["ftyp", "styp", "moof"].includes(seg.subarray(4, 8).toString("latin1"));
        check("GET /api/play/proxy passes HLS segments through byte-exact", isTs || isMp4, seg.subarray(0, 8).toString("hex"));
      }
    }
  }
} catch (err) {
  check("smoke run", false, String(err));
  console.log(dim(apiLog));
}

const n = failed();
console.log(n ? `\n${n} check(s) failed.` : "\nsmoke ok.");
stop(n ? 1 : 0);
