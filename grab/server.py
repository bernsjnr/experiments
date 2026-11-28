#!/usr/bin/env python3
"""Grab: tiny local server behind the web app. Needs yt-dlp and ffmpeg.

  python server.py                 # localhost only
  python server.py --host 0.0.0.0  # reachable from your phone on the same wifi
  GRAB_TOKEN=secret python server.py --host 0.0.0.0   # require a passcode
"""
import argparse, json, mimetypes, os, re, shutil, tempfile, threading, time, uuid
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse, unquote

import yt_dlp

ROOT = Path(__file__).parent
TOKEN = os.environ.get("GRAB_TOKEN", "")
WORK = Path(tempfile.mkdtemp(prefix="grab-"))
JOBS = {}
TTL = 3600

PRESETS = {
    "best":  {"format": "bv*+ba/b", "audio": False},
    "1080":  {"format": "bv*[height<=1080]+ba/b[height<=1080]", "audio": False},
    "720":   {"format": "bv*[height<=720]+ba/b[height<=720]", "audio": False},
    "audio": {"format": "ba/b", "audio": True},
}


def valid_url(u):
    p = urlparse(u or "")
    return p.scheme in ("http", "https") and bool(p.netloc)


def info(url):
    with yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "noplaylist": True, "skip_download": True}) as y:
        d = y.extract_info(url, download=False)
    heights = sorted({f["height"] for f in d.get("formats", []) if f.get("height")}, reverse=True)
    return {
        "title": d.get("title") or "Untitled",
        "site": d.get("extractor_key") or "",
        "thumb": d.get("thumbnail") or "",
        "duration": d.get("duration"),
        "uploader": d.get("uploader") or "",
        "heights": heights,
    }


def run(job_id, url, preset):
    job = JOBS[job_id]
    cfg = PRESETS[preset]
    out = WORK / job_id
    out.mkdir()

    def hook(h):
        if h["status"] == "downloading":
            total = h.get("total_bytes") or h.get("total_bytes_estimate") or 0
            job["pct"] = round(h["downloaded_bytes"] / total * 100, 1) if total else job["pct"]
            job["eta"] = h.get("eta")
            job["speed"] = h.get("speed")
        elif h["status"] == "finished":
            job["stage"] = "finishing"

    opts = {
        "format": cfg["format"], "outtmpl": str(out / "%(title).120B.%(ext)s"),
        "noplaylist": True, "quiet": True, "no_warnings": True, "retries": 10,
        "fragment_retries": 10, "progress_hooks": [hook], "merge_output_format": "mp4",
        "windowsfilenames": True,
    }
    if cfg["audio"]:
        opts["postprocessors"] = [{"key": "FFmpegExtractAudio", "preferredcodec": "mp3", "preferredquality": "0"}]
    cb = os.environ.get("GRAB_COOKIES_FROM")
    if cb:
        opts["cookiesfrombrowser"] = (cb,)
    try:
        with yt_dlp.YoutubeDL(opts) as y:
            y.download([url])
        files = [f for f in out.iterdir() if f.is_file() and not f.name.endswith((".part", ".ytdl"))]
        if not files:
            raise RuntimeError("Nothing was downloaded.")
        f = max(files, key=lambda p: p.stat().st_size)
        job.update(status="done", pct=100, file=f.name, size=f.stat().st_size)
    except Exception as e:
        msg = re.sub(r"\x1b\[[0-9;]*m", "", str(e)).replace("ERROR: ", "")
        job.update(status="error", error=msg[:400])
    job["finished"] = time.time()


def reaper():
    while True:
        time.sleep(300)
        for k, j in list(JOBS.items()):
            if time.time() - j.get("finished", time.time()) > TTL:
                JOBS.pop(k, None)
                shutil.rmtree(WORK / k, ignore_errors=True)


class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def send_json(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b)

    def authed(self):
        if not TOKEN:
            return True
        q = urlparse(self.path).query
        return self.headers.get("X-Token") == TOKEN or f"t={TOKEN}" in q.split("&")

    def do_GET(self):
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            if not self.authed():
                return self.send_json({"error": "Wrong passcode."}, 401)
            m = re.fullmatch(r"/api/job/([0-9a-f]{32})", path)
            if m:
                j = JOBS.get(m.group(1))
                return self.send_json(j or {"error": "Unknown job."}, 200 if j else 404)
            m = re.fullmatch(r"/api/file/([0-9a-f]{32})", path)
            if m and m.group(1) in JOBS and JOBS[m.group(1)].get("file"):
                j = JOBS[m.group(1)]
                f = WORK / m.group(1) / j["file"]
                self.send_response(200)
                self.send_header("Content-Type", mimetypes.guess_type(f.name)[0] or "application/octet-stream")
                self.send_header("Content-Length", str(f.stat().st_size))
                cd = "attachment; filename*=UTF-8''" + __import__("urllib.parse").parse.quote(f.name)
                if "inline" in self.path: cd = "inline"
                self.send_header("Content-Disposition", cd)
                self.end_headers()
                with open(f, "rb") as fh:
                    shutil.copyfileobj(fh, self.wfile)
                return
            return self.send_json({"error": "Not found."}, 404)
        if path == "/api/auth":
            return self.send_json({"ok": True})
        name = "index.html" if path in ("/", "") else unquote(path.lstrip("/"))
        f = (ROOT / "web" / name).resolve()
        if not str(f).startswith(str((ROOT / "web").resolve())) or not f.is_file():
            self.send_response(404); self.end_headers(); return
        b = f.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", (mimetypes.guess_type(f.name)[0] or "text/plain") + ("; charset=utf-8" if f.suffix in (".html", ".js", ".webmanifest", ".svg") else ""))
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_POST(self):
        if not self.authed():
            return self.send_json({"error": "Wrong passcode."}, 401)
        n = int(self.headers.get("Content-Length") or 0)
        try:
            body = json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            return self.send_json({"error": "Bad request."}, 400)
        url = (body.get("url") or "").strip()
        if not valid_url(url):
            return self.send_json({"error": "That doesn't look like a link."}, 400)
        path = urlparse(self.path).path
        if path == "/api/info":
            try:
                return self.send_json(info(url))
            except Exception as e:
                msg = re.sub(r"\x1b\[[0-9;]*m", "", str(e)).replace("ERROR: ", "")
                return self.send_json({"error": msg[:400]}, 422)
        if path == "/api/start":
            preset = body.get("preset", "best")
            if preset not in PRESETS:
                return self.send_json({"error": "Bad preset."}, 400)
            jid = uuid.uuid4().hex
            JOBS[jid] = {"status": "working", "pct": 0, "stage": "downloading", "eta": None, "speed": None}
            threading.Thread(target=run, args=(jid, url, preset), daemon=True).start()
            return self.send_json({"id": jid})
        self.send_json({"error": "Not found."}, 404)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8787)
    a = ap.parse_args()
    if a.host != "127.0.0.1" and not TOKEN:
        print("Warning: exposed on the network with no GRAB_TOKEN set. Anyone who can reach this can use it.")
    threading.Thread(target=reaper, daemon=True).start()
    print(f"Grab running at http://{a.host}:{a.port}")
    try:
        ThreadingHTTPServer((a.host, a.port), H).serve_forever()
    finally:
        shutil.rmtree(WORK, ignore_errors=True)


if __name__ == "__main__":
    main()
