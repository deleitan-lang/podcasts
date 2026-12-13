#!/usr/bin/env python3
"""Personal podcast server: serves the PWA (web/), the catalog/index (data/) and streams audio with Range support.
YouTube audio is resolved with yt-dlp on THIS machine (so run it at home / on your own server, not on a datacenter IP).
Run:  python3 server.py [--port 8080] [--host 0.0.0.0]      Optional: PODCAST_PASSWORD=secret  (HTTP basic auth, user: any)"""
import argparse, base64, json, mimetypes, os, re, subprocess, sys, threading, time, urllib.request, urllib.parse
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
ROOT = os.path.dirname(os.path.abspath(__file__)); WEB = os.path.join(ROOT, "web"); DATA = os.path.join(ROOT, "data")
PASSWORD = os.environ.get("PODCAST_PASSWORD"); CHUNK = 8 * 1024 * 1024
_cat = {"t": 0, "eps": {}}; _res = {}; _lock = threading.Lock()

def episodes():
    p = os.path.join(DATA, "catalog.json")
    if os.path.getmtime(p) != _cat["t"]:
        d = json.load(open(p, encoding="utf-8")); m = {}
        for s in d["shows"]:
            for e in ([x for se in s["series"] for x in se["episodes"]] if s["kind"] == "series" else s["episodes"]): m[e["id"]] = e
        _cat.update(t=os.path.getmtime(p), eps=m)
    return _cat["eps"]

def resolve(e):
    """-> (url, headers, size, content_type)"""
    if e.get("audio"): return e["audio"], {"User-Agent": "Mozilla/5.0"}, None, "audio/mpeg"
    k = e["yt"]
    with _lock:
        c = _res.get(k)
        if c and c[0] > time.time(): return c[1]
    r = subprocess.run(["yt-dlp", "-J", "-f", "bestaudio[ext=m4a]/bestaudio", "--no-playlist", "https://www.youtube.com/watch?v=" + k], capture_output=True, text=True, timeout=90)
    if r.returncode: raise RuntimeError(r.stderr[-400:])
    j = json.loads(r.stdout); out = (j["url"], j.get("http_headers", {}), j.get("filesize") or j.get("filesize_approx"), "audio/mp4" if j.get("ext") == "m4a" else "audio/webm")
    with _lock: _res[k] = (time.time() + 3600, out)
    return out

class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def _auth(self):
        if not PASSWORD: return True
        a = self.headers.get("Authorization", "")
        if a.startswith("Basic ") and base64.b64decode(a[6:]).decode(errors="ignore").split(":", 1)[-1] == PASSWORD: return True
        self.send_response(401); self.send_header("WWW-Authenticate", 'Basic realm="podcasts"'); self.send_header("Content-Length", "0"); self.end_headers(); return False
    def do_GET(self):
        if not self._auth(): return
        path = urllib.parse.unquote(urllib.parse.urlparse(self.path).path)
        try:
            if path.startswith("/audio/"): return self.audio(path[7:])
            base, rel = (DATA, path[6:]) if path.startswith("/data/") else (WEB, path.lstrip("/") or "index.html")
            f = os.path.normpath(os.path.join(base, rel))
            if not f.startswith(base) or not os.path.isfile(f): self.send_response(404); self.send_header("Content-Length", "0"); self.end_headers(); return
            b = open(f, "rb").read(); ct = mimetypes.guess_type(f)[0] or "application/octet-stream"
            self.send_response(200); self.send_header("Content-Type", ct + ("; charset=utf-8" if ct.startswith("text/") or "json" in ct or "javascript" in ct else ""))
            self.send_header("Cache-Control", "no-cache"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
        except (BrokenPipeError, ConnectionResetError): pass
        except Exception as ex: print("ERR", path, ex, file=sys.stderr)

    def audio(self, eid):
        e = episodes().get(eid)
        if not e: self.send_response(404); self.send_header("Content-Length", "0"); self.end_headers(); return
        try: url, hdr, size, ct = resolve(e)
        except Exception as ex:
            msg = str(ex).encode(); self.send_response(502); self.send_header("Content-Length", str(len(msg))); self.end_headers(); self.wfile.write(msg); return
        rng = self.headers.get("Range"); start, end = 0, None
        if rng and (m := re.match(r"bytes=(\d+)-(\d*)", rng)): start = int(m[1]); end = int(m[2]) if m[2] else None
        def up(a, b):
            h = dict(hdr); h["Range"] = f"bytes={a}-{b if b is not None else ''}"
            return urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=60)
        first = up(start, (min(end, start + CHUNK - 1) if end is not None else start + CHUNK - 1))
        cr = first.headers.get("Content-Range"); total = int(cr.split("/")[1]) if cr and "/" in cr else (size or int(first.headers.get("Content-Length", 0)))
        end = total - 1 if end is None else min(end, total - 1)
        self.send_response(206 if rng else 200); self.send_header("Content-Type", ct); self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if rng: self.send_header("Content-Range", f"bytes {start}-{end}/{total}")
        self.end_headers(); pos = start; resp = first
        while pos <= end:
            while True:
                b = resp.read(65536)
                if not b: break
                if pos + len(b) > end + 1: b = b[: end + 1 - pos]
                self.wfile.write(b); pos += len(b)
                if pos > end: break
            if pos > end: break
            resp = up(pos, min(end, pos + CHUNK - 1))

if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("--port", type=int, default=8080); ap.add_argument("--host", default="0.0.0.0"); a = ap.parse_args()
    print(f"http://localhost:{a.port}  (data: {DATA})"); ThreadingHTTPServer((a.host, a.port), H).serve_forever()
