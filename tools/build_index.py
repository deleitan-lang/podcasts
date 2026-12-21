#!/usr/bin/env python3
"""Builds the content index (transcripts + topics + chapters) used by in-app search and the synced transcript view.

  python3 tools/build_index.py --show abraham            # YouTube: uses YouTube's Hebrew captions when they exist, else Whisper
  python3 tools/build_index.py --show dalyot --limit 20  # 103FM: Whisper transcription (newest first)
  python3 tools/build_index.py --merge-only              # just rebuild data/index/<show>.json from cached per-episode files

Safe to stop/re-run: finished episodes are cached in data/index/_ep/. Needs (on your own machine): pip install yt-dlp faster-whisper
Whisper model: default ivrit-ai/whisper-large-v3-turbo-ct2 (best Hebrew; wants a GPU). On CPU use e.g. --model ivrit-ai/whisper-small-he-ct2? or 'small'."""
import argparse, json, math, os, re, subprocess, sys, tempfile, urllib.request, collections
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); DATA = os.path.join(ROOT, "data"); EP = os.path.join(DATA, "index", "_ep")
try: YT = json.load(open(os.path.join(DATA, "series_map.json"), encoding="utf-8")).get("match", {})
except Exception: YT = {}
SEG = 20.0   # seconds per transcript line

def catalog():
    d = json.load(open(os.path.join(DATA, "catalog.json"), encoding="utf-8")); out = {}
    for s in d["shows"]:
        eps = [x for se in s["series"] for x in se["episodes"]] if s["kind"] == "series" else s["episodes"]
        seen = set(); out[s["id"]] = [e for e in eps if not (e["id"] in seen or seen.add(e["id"]))]
    return out

def group(items):
    """items: [(start_sec, text)] -> lines of ~SEG seconds"""
    out, buf, t0 = [], [], None
    for t, x in items:
        x = re.sub(r"\s+", " ", x).strip()
        if not x: continue
        if t0 is None: t0 = t
        buf.append(x)
        if t - t0 >= SEG or sum(map(len, buf)) > 180: out.append([int(t0), " ".join(buf)]); buf, t0 = [], None
    if buf: out.append([int(t0), " ".join(buf)])
    return out

def yt_captions(vid, tmp):
    """-> (lines|None, chapters)"""
    subprocess.run(["yt-dlp", "--skip-download", "--write-auto-subs", "--write-subs", "--sub-langs", "he,iw", "--sub-format", "json3", "--write-info-json", "-o", os.path.join(tmp, "%(id)s"), "https://www.youtube.com/watch?v=" + vid], capture_output=True)
    chapters, lines = [], None
    ij = os.path.join(tmp, vid + ".info.json")
    if os.path.exists(ij):
        info = json.load(open(ij, encoding="utf-8")); chapters = [[int(c["start_time"]), c["title"]] for c in (info.get("chapters") or [])]
    for lang in ("he", "iw"):
        f = os.path.join(tmp, f"{vid}.{lang}.json3")
        if os.path.exists(f):
            j = json.load(open(f, encoding="utf-8")); items = []
            for ev in j.get("events", []):
                if "segs" in ev: items.append((ev.get("tStartMs", 0) / 1000, "".join(s.get("utf8", "") for s in ev["segs"])))
            lines = group(items); break
    return lines, chapters

_model = None
def whisper(url_or_vid, args, tmp, is_yt, key="x"):
    global _model
    from faster_whisper import WhisperModel
    if _model is None: _model = WhisperModel(args.model, device=args.device, compute_type=("int8" if args.compute == "default" and args.device in ("auto", "cpu") else args.compute))
    f = os.path.join(tmp, "a.audio")
    if is_yt: subprocess.run(["yt-dlp", "-f", "bestaudio", "-o", f, "https://www.youtube.com/watch?v=" + url_or_vid], check=True, capture_output=True)
    else:
        with urllib.request.urlopen(urllib.request.Request(url_or_vid, headers={"User-Agent": "Mozilla/5.0"}), timeout=120) as r, open(f, "wb") as o:
            while (b := r.read(1 << 20)): o.write(b)
    # resumable: raw segments are checkpointed, so a restart continues where it stopped instead of starting a 1-hour episode over
    part = os.path.join(EP, key + ".part.json"); raw = json.load(open(part, encoding="utf-8")) if os.path.exists(part) else []
    start = raw[-1][2] if raw else 0.0
    segs, _ = _model.transcribe(f, language="he", vad_filter=True, beam_size=1, condition_on_previous_text=False, clip_timestamps=[start] if start else "0")  # ~0.6x real time on 4 CPU cores
    for k, sg in enumerate(segs):
        raw.append([sg.start, sg.text, sg.end])
        if k % 15 == 14: json.dump(raw, open(part, "w", encoding="utf-8"), ensure_ascii=False)
    if os.path.exists(part): os.remove(part)
    return group([(r[0], r[1]) for r in raw])

def process(e, args):
    out = os.path.join(EP, e["id"] + ".json")
    if os.path.exists(out): return False
    with tempfile.TemporaryDirectory() as tmp:
        chapters, lines = [], None
        yt = e.get("yt") or YT.get(e.get("guid"))            # matching YouTube video (its captions are free)
        if yt and not args.no_captions: lines, chapters = yt_captions(yt, tmp)
        if not lines and not args.no_whisper: lines = whisper(e["audio"], args, tmp, False, e["id"])   # the publisher's mp3
        if not lines: print("  no transcript:", e["title"]); return False
    json.dump({"id": e["id"], "segs": lines, "chapters": chapters}, open(out, "w", encoding="utf-8"), ensure_ascii=False); return True

STOP = set("את של על הוא היא הם הן זה זאת זו אני אתה אנחנו אתם כי אם לא כן גם אבל או כל מה מי איך למה כמו עם אל מן עד אז כאן שם פה עוד רק כבר יש אין היה היתה היו להיות יהיה אומר אמר אמרתי בעצם בעצם למשל נגיד אתה את אנו זאת הזה הזאת האלה ואז אולי בכלל פשוט בסדר ממש מאוד יותר פחות דבר דברים דבר שזה שלא שיש שאני שהוא שהיא וגם אבל כלומר איזה איזו הרבה קצת בוא תראו תראה כזה כזאת אותו אותה אותם עליו עליה לנו לי לך לו לה להם שלי שלך שלו שלה אחד אחת שני שתי כך כן זהו הנה בין אחרי לפני תוך מול ללא".split())
def toks(s): return [w for w in re.findall(r"[א-ת]{3,}", s.replace("׳", "").replace("'", "")) ]
def stem(w): return re.sub(r"^(וה|וב|ול|מה|שה|כש|לכש|ו|ה|ב|ל|כ|מ|ש)(?=.{3,})", "", w)

def merge(show, eps):
    cached = {}; 
    for e in eps:
        f = os.path.join(EP, e["id"] + ".json")
        if os.path.exists(f): cached[e["id"]] = json.load(open(f, encoding="utf-8"))
    ids = list(cached); docs = {}
    for i in ids:
        c = collections.Counter(stem(w) for l in cached[i]["segs"] for w in toks(l[1]) if stem(w) not in STOP and w not in STOP); docs[i] = c
    df = collections.Counter(w for c in docs.values() for w in c); N = max(1, len(ids)); surface = {}
    for i in ids:
        for l in cached[i]["segs"]:
            for w in toks(l[1]): surface.setdefault(stem(w), collections.Counter())[w] += 1
    meta, segs = [], []
    for n, i in enumerate(ids):
        tf = docs[i]; tot = sum(tf.values()) or 1
        sc = sorted(((c / tot) * math.log((N + 1) / (df[w] + .5)) * (1 if len(w) > 3 else .5), w) for w, c in tf.items() if c >= 3)[::-1][:10]
        topics = [surface[w].most_common(1)[0][0] for _, w in sc]
        meta.append({"topics": topics, "chapters": cached[i]["chapters"]})
        segs += [[n, l[0], l[1]] for l in cached[i]["segs"]]
    p = os.path.join(DATA, "index", show + ".json"); os.makedirs(os.path.dirname(p), exist_ok=True)
    json.dump({"eps": ids, "meta": meta, "segs": segs}, open(p, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print(f"{show}: {len(ids)} episodes, {len(segs)} lines -> {p} ({os.path.getsize(p)//1024} KB)")

if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("--show", action="append"); ap.add_argument("--limit", type=int, default=0); ap.add_argument("--merge-only", action="store_true")
    ap.add_argument("--no-whisper", action="store_true", help="YouTube captions only"); ap.add_argument("--no-captions", action="store_true", help="skip YouTube, transcribe the mp3 with Whisper"); ap.add_argument("--model", default="ivrit-ai/whisper-large-v3-turbo-ct2")
    ap.add_argument("--device", default="auto"); ap.add_argument("--compute", default="default"); args = ap.parse_args()
    os.makedirs(EP, exist_ok=True); cat = catalog()
    for show in (args.show or list(cat)):
        eps = cat[show]; attempted = 0
        if not args.merge_only:
            for k, e in enumerate(eps):
                if os.path.isfile(os.path.join(EP, e["id"] + ".json")): continue      # already transcribed
                if args.limit and attempted >= args.limit: break
                attempted += 1
                print(f"[{show} {k+1}/{len(eps)}] {e['title']}", flush=True)
                try:
                    if process(e, args): merge(show, eps)      # keep the index fresh after every episode (the job may be stopped any time)
                except KeyboardInterrupt: break
                except Exception as ex: print("  failed:", ex)
        merge(show, eps)
