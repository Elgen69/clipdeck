import json
import mimetypes
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.parse
import uuid
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
HOST = "127.0.0.1"
PORT = 8765
VIDEO_EXTS = {".mp4", ".mkv", ".webm", ".mov", ".m4v"}

JOBS = {}
JOBS_LOCK = threading.Lock()


def check_needs_faststart(file_path: Path) -> bool:
    """Return True if an MP4/MOV file lacks a seek index (e.g. fragmented fMP4)."""
    if file_path.suffix.lower() not in {".mp4", ".m4v", ".mov"}:
        return False
    try:
        res = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format_tags=major_brand:stream=nb_frames",
                "-of",
                "json",
                str(file_path),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=20,
        )
        if res.returncode != 0:
            return False
        info = json.loads(res.stdout or "{}")
        brand = (info.get("format", {}).get("tags", {}) or {}).get("major_brand", "")
        if brand in {"iso5", "iso6", "dash"}:
            return True
        for stream in info.get("streams", []):
            if stream.get("nb_frames") in (None, "N/A", "0"):
                return True
    except Exception:
        return False
    return False


def remux_faststart(file_path: Path) -> None:
    """Losslessly remux video with +faststart so scrubbing and skipping work immediately."""
    tmp_path = file_path.with_name(f"{file_path.stem}.remux{file_path.suffix}")
    res = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(file_path),
            "-c",
            "copy",
            "-movflags",
            "+faststart",
            str(tmp_path),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if res.returncode == 0 and tmp_path.exists() and tmp_path.stat().st_size > 0:
        shutil.move(str(tmp_path), str(file_path))
    elif tmp_path.exists():
        tmp_path.unlink(missing_ok=True)


def run_download_job(job_id: str, url: str) -> None:
    def update(**kwargs):
        with JOBS_LOCK:
            JOBS[job_id].update(kwargs)

    def add_log(line: str):
        with JOBS_LOCK:
            logs = JOBS[job_id]["logs"]
            logs.append(line)
            if len(logs) > 40:
                del logs[:-40]

    output_tmpl = str(BASE_DIR / "%(title)s [%(id)s].%(ext)s")
    cmd = [
        "yt-dlp",
        "--newline",
        "--progress",
        "--no-playlist",
        "--print",
        "after_move:FINAL_PATH:%(filepath)s",
        "-o",
        output_tmpl,
        url,
    ]

    final_path = None
    pct_re = re.compile(r"\[download\]\s+(\d+(?:\.\d+)?%[^\r\n]*)")

    try:
        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=env,
        )

        for raw_line in proc.stdout:
            line = raw_line.strip()
            if not line:
                continue
            if line.startswith("FINAL_PATH:"):
                final_path = Path(line.split("FINAL_PATH:", 1)[1].strip())
                continue
            m = pct_re.search(line)
            if m:
                update(progress=m.group(1))
            else:
                add_log(line)

        code = proc.wait()
        if code != 0 or not final_path or not final_path.exists():
            update(status="error", error="yt-dlp failed. Check logs for details.")
            return

        if check_needs_faststart(final_path):
            update(status="remuxing", progress="Remuxing for instant seek...")
            add_log("Remuxing fragmented MP4 with ffmpeg (+faststart)...")
            remux_faststart(final_path)

        update(
            status="done",
            progress="100% Ready",
            filename=final_path.name,
            video_url=f"/videos/{urllib.parse.quote(final_path.name)}",
        )
    except Exception as exc:
        update(status="error", error=str(exc))


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        return

    def send_json(self, payload, status=HTTPStatus.OK):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def serve_file_with_range(self, file_path: Path):
        if not file_path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return

        size = file_path.stat().st_size
        ctype, _ = mimetypes.guess_type(str(file_path))
        ctype = ctype or "application/octet-stream"
        range_header = self.headers.get("Range")

        start = 0
        end = size - 1
        status = HTTPStatus.OK

        if range_header:
            m = re.match(r"bytes=(\d*)-(\d*)", range_header)
            if m:
                if m.group(1):
                    start = int(m.group(1))
                if m.group(2):
                    end = int(m.group(2))
                elif not m.group(1):
                    # Suffix range bytes=-N
                    start = max(0, size - end)
                    end = size - 1
                end = min(end, size - 1)
                if start > end or start >= size:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                status = HTTPStatus.PARTIAL_CONTENT

        length = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if status == HTTPStatus.PARTIAL_CONTENT:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()

        if self.command == "HEAD":
            return

        chunk_size = 256 * 1024
        with open(file_path, "rb") as fh:
            fh.seek(start)
            remaining = length
            while remaining > 0:
                chunk = fh.read(min(chunk_size, remaining))
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    break
                remaining -= len(chunk)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/" or path == "/player.html":
            player_path = BASE_DIR / "player.html"
            if not player_path.exists():
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            data = player_path.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)
            return

        if path == "/api/health":
            self.send_json({"ok": True, "folder": str(BASE_DIR)})
            return

        if path == "/api/videos":
            files = []
            for p in BASE_DIR.iterdir():
                if p.is_file() and p.suffix.lower() in VIDEO_EXTS and ".remux" not in p.name:
                    stat = p.stat()
                    files.append(
                        {
                            "name": p.name,
                            "size": stat.st_size,
                            "mtime": stat.st_mtime,
                            "url": f"/videos/{urllib.parse.quote(p.name)}",
                        }
                    )
            files.sort(key=lambda x: x["mtime"], reverse=True)
            self.send_json({"videos": files})
            return

        if path.startswith("/api/status/"):
            job_id = path.split("/api/status/", 1)[1]
            with JOBS_LOCK:
                job = JOBS.get(job_id)
                if not job:
                    self.send_json({"error": "Job not found"}, HTTPStatus.NOT_FOUND)
                    return
                self.send_json(dict(job))
            return

        if path.startswith("/videos/"):
            rel = urllib.parse.unquote(path[len("/videos/") :])
            target = (BASE_DIR / rel).resolve()
            if target.parent != BASE_DIR.resolve():
                self.send_error(HTTPStatus.FORBIDDEN)
                return
            self.serve_file_with_range(target)
            return

        self.send_error(HTTPStatus.NOT_FOUND)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/api/download":
            self.send_error(HTTPStatus.NOT_FOUND)
            return

        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except Exception:
            self.send_json({"error": "Invalid JSON"}, HTTPStatus.BAD_REQUEST)
            return

        url = (data.get("url") or "").strip()
        if not (url.startswith("http://") or url.startswith("https://")):
            self.send_json({"error": "Enter a valid http/https video URL."}, HTTPStatus.BAD_REQUEST)
            return

        job_id = uuid.uuid4().hex[:10]
        with JOBS_LOCK:
            JOBS[job_id] = {
                "job_id": job_id,
                "url": url,
                "status": "downloading",
                "progress": "Starting yt-dlp...",
                "logs": [],
                "filename": None,
                "video_url": None,
                "error": None,
            }

        t = threading.Thread(target=run_download_job, args=(job_id, url), daemon=True)
        t.start()
        self.send_json({"job_id": job_id}, HTTPStatus.ACCEPTED)


def main():
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Video Player & Downloader running at http://{HOST}:{PORT}")
    print(f"Folder: {BASE_DIR}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
