import http from "node:http";
import { config } from "./config.js";
import { sendStatus, setCors } from "./http.js";
import { handleApp } from "./routes/app.js";
import { instanceInfo, requestMedia, session, tunnel } from "./routes/download.js";
import { handleDiscover } from "./routes/search.js";
import { startRetention } from "./retention.js";

const server = http.createServer(async (req, res) => {
  setCors(res);
  if (req.method === "OPTIONS") return sendStatus(res, 204);

  const url = new URL(req.url ?? "/", "http://localhost");
  try {
    if (url.pathname === "/") {
      if (req.method === "GET" || req.method === "HEAD") return instanceInfo(req, res);
      if (req.method === "POST") return await requestMedia(req, res);
      return sendStatus(res, 405);
    }
    if (url.pathname === "/session" && req.method === "POST") return session(req, res);
    if (url.pathname === "/tunnel" && (req.method === "GET" || req.method === "HEAD")) return await tunnel(req, res, url.searchParams);

    if ((url.pathname.startsWith("/api/search") || url.pathname.startsWith("/api/preview")) && (await handleDiscover(req, res, url))) return;
    if (url.pathname.startsWith("/api/") && (await handleApp(req, res, url))) return;
    sendStatus(res, 404);
  } catch (err) {
    console.error(`[${req.method} ${url.pathname}]`, err);
    if (!res.headersSent) sendStatus(res, 500);
    else res.destroy();
  }
});

server.listen(config.port, config.host, () => {
  console.log(`api ready on http://${config.host}:${config.port}`);
  console.log(`media: ${config.mediaDir}`);
  console.log(`mode: ${config.appMode}`);
  startRetention().catch((err) => console.warn("[startup] library sync failed:", err));
});
