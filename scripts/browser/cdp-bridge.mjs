// `node scripts/browser/cdp-bridge.mjs` (run in the background): holds ONE DevTools connection to your running
// browser, so its "allow remote debugging?" prompt appears only once, and relays commands from 127.0.0.1:9339.
// POST {method, params, sessionId} -> CDP result. Drive it with scripts/browser/cdp.py. See docs/runbooks/browser-automation.md.
// Profile: BROWSER_PROFILE_DIR (default: Opera GX Stable). Stop it when done (kill the process) to drop the connection.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const profile = process.env.BROWSER_PROFILE_DIR || path.join(process.env.APPDATA ?? "", "Opera Software", "Opera GX Stable");
const portFile = path.join(profile, "DevToolsActivePort"); // written by the browser when remote debugging is on
const [port, wsPath] = fs.readFileSync(portFile, "utf8").trim().split(/\r?\n/);
const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
let seq = 0;
const pending = new Map();
ws.addEventListener("message", (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
});
ws.addEventListener("close", () => {
  console.log("devtools connection closed");
  process.exit(0);
});
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", () => reject(new Error("could not connect (was the prompt declined?)")), { once: true });
});
console.log(`connected to the browser (${profile})`);

const send = (method, params = {}, sessionId) =>
  new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    setTimeout(() => pending.has(id) && (pending.delete(id), resolve({ error: { message: "timeout" } })), 120_000);
  });

http
  .createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    try {
      const { method, params, sessionId } = JSON.parse(body || "{}");
      const r = await send(method, params, sessionId);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(r));
    } catch (e) {
      res.writeHead(500);
      res.end(String(e));
    }
  })
  .listen(9339, "127.0.0.1", () => console.log("bridge on 127.0.0.1:9339"));
