#!/usr/bin/env python3
"""Builds data/catalog.json: shows -> series -> episodes. Run: python3 tools/build_catalog.py"""
import hashlib, json, re, subprocess, sys, html, email.utils, datetime, urllib.request, os
from concurrent.futures import ThreadPoolExecutor
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "catalog.json")

def ytdlp(url):
    r = subprocess.run(["yt-dlp", "--flat-playlist", "-J", url], capture_output=True, text=True)
    try: return json.loads(r.stdout)
    except Exception: return None

ABRAHAM_RSS = "https://serve.podhome.fm/rss/a21f44c6-8d6d-48dc-a7ce-3cc24f7f54a9"   # official podcast feed linked from mikyab.net
MAP = os.path.join(ROOT, "data", "series_map.json")

def _dur(s):
    p = [int(x) for x in s.split(":")]
    while len(p) < 3: p.insert(0, 0)
    return p[0] * 3600 + p[1] * 60 + p[2]

def _yt_series():
    """Playlists of @mikyabnet (series structure). Needs YouTube; falls back to the cached map (data/series_map.json)."""
    cache = json.load(open(MAP, encoding="utf-8")) if os.path.exists(MAP) else {"series": [], "match": {}}
    try:
        pls = ytdlp("https://www.youtube.com/@mikyabnet/playlists")["entries"]
        def one(p):
            d = ytdlp("https://www.youtube.com/playlist?list=" + p["id"])
            if not d: return None
            return {"id": p["id"], "title": p["title"], "videos": [{"yt": e["id"], "title": e.get("title") or "", "duration": e.get("duration")} for e in (d.get("entries") or []) if e and e.get("id")]}
        with ThreadPoolExecutor(6) as ex: series = [x for x in ex.map(one, pls) if x and x["videos"]]
        if series: cache["series"] = series
    except Exception as ex: print("YouTube unavailable, using cached series map:", ex, file=sys.stderr)
    return cache

def build_abraham():
    """Audio = official podcast mp3 files (direct links, CORS+Range ok). Series = YouTube playlists, matched by link/duration."""
    xml = urllib.request.urlopen(urllib.request.Request(ABRAHAM_RSS, headers={"User-Agent": "Mozilla/5.0"}), timeout=90).read().decode("utf-8", "ignore")
    img = re.search(r"<itunes:image href=\"([^\"]+)\"", xml)
    rss = []
    for it in re.findall(r"<item>.*?</item>", xml, re.S):
        g = lambda t: (re.search(r"<%s[^>]*>(.*?)</%s>" % (t, t), it, re.S) or [None, ""])[1]
        en = re.search(r'<enclosure url="([^"]+)"', it)
        if not en: continue
        d = g("itunes:duration"); guid = g("guid").strip()
        rss.append({"id": "ab_" + hashlib.md5(guid.encode()).hexdigest()[:12], "guid": guid, "title": html.unescape(re.sub(r"<!\[CDATA\[|\]\]>", "", g("title"))).strip(), "audio": en.group(1),
                    "date": email.utils.parsedate_to_datetime(g("pubDate")).strftime("%Y-%m-%d"), "duration": _dur(d) if d else None, "link": g("link").strip()})
    mp = _yt_series(); match = mp.setdefault("match", {}); yt = {v["yt"]: v for s in mp["series"] for v in s["videos"]}
    used = set(match.values())
    bydur = {}
    for k, v in yt.items():
        if v.get("duration"): bydur.setdefault(v["duration"], []).append(k)
    tok = lambda s: set(re.findall(r"[\u05d0-\u05ea]{2,}|[a-z0-9]{3,}", s.lower()))
    for r in rss:
        if r["guid"] in match: continue
        m = re.search(r"youtu\.be/([\w-]{11})|v=([\w-]{11})", r["link"]); k = m and (m[1] or m[2])
        if k in yt: match[r["guid"]] = k; used.add(k); continue
        if not r["duration"]: continue
        c = [k for d in (r["duration"] - 1, r["duration"], r["duration"] + 1) for k in bydur.get(d, []) if k not in used]
        if len(c) > 1:
            sc = sorted(((len(tok(r["title"]) & tok(yt[k]["title"])), k) for k in c), reverse=True); c = [sc[0][1]] if sc[0][0] > sc[1][0] else []
        if len(c) == 1: match[r["guid"]] = c[0]; used.add(c[0])
    json.dump(mp, open(MAP, "w", encoding="utf-8"), ensure_ascii=False)
    by_yt = {match[r["guid"]]: r for r in rss if r["guid"] in match}
    series, seen = [], set()
    for s in mp["series"]:
        eps = [dict(by_yt[v["yt"]], n=i + 1) for i, v in enumerate(s["videos"]) if v["yt"] in by_yt]
        if eps: series.append({"id": s["id"], "title": s["title"], "episodes": eps}); seen.update(e["id"] for e in eps)
    rest = sorted((r for r in rss if r["id"] not in seen), key=lambda r: r["date"], reverse=True)
    allx = sorted(rss, key=lambda r: r["date"], reverse=True)
    series.insert(0, {"id": "_new", "title": "הקלטות אחרונות (הכול, חדשים קודם)", "episodes": allx[:100]})
    if rest: series.append({"id": "_other", "title": "הקלטות נוספות (ללא סדרה)", "episodes": rest})
    print("abraham: %d feed episodes, %d matched to a series, %d unsorted" % (len(rss), len(rss) - len(rest), len(rest)))
    return {"id": "abraham", "title": "הרב מיכאל אברהם", "subtitle": "שיעורים", "kind": "series",
            "cover": img.group(1) if img else "", "source": "podcast", "series": series}

def build_dalyot():
    xml = urllib.request.urlopen(urllib.request.Request("https://103fm.maariv.co.il/rss/mediarss.aspx?programId=59&fullMedia=1", headers={"User-Agent": "Mozilla/5.0"}), timeout=60).read().decode("utf-8-sig")
    eps = []
    for it in re.findall(r"<item>.*?</item>", xml, re.S):
        g = lambda t: (re.search(r"<%s[^>]*>(.*?)</%s>" % (t, t), it, re.S) or [None, ""])[1]
        m = re.search(r'<enclosure url="([^"]+)"', it)
        if not m: continue
        dt = email.utils.parsedate_to_datetime(g("pubDate"))
        title = html.unescape(g("title")).strip()
        eps.append({"id": "103_" + re.sub(r"\W", "", m.group(1).split("/")[-1].rsplit(".", 1)[0]), "title": title,
                    "date": dt.strftime("%Y-%m-%d"), "audio": m.group(1), "duration": None})
    eps.sort(key=lambda e: e["date"], reverse=True)
    for e in eps:
        if not re.search(r"\d{4}", e["title"]): e["title"] = "%s – %s" % (e["title"], e["date"])
    return {"id": "dalyot", "title": "מיכל דליות", "subtitle": "103FM · התוכנית המלאה", "kind": "flat",
            "cover": "https://103fm.maariv.co.il/download/programs/imgNew_59.jpg", "source": "103fm", "episodes": eps}

if __name__ == "__main__":
    shows = []
    for fn in (build_abraham, build_dalyot):
        try: shows.append(fn())
        except Exception as ex: print("FAILED", fn.__name__, ex, file=sys.stderr)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump({"generated": datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None).isoformat() + "Z", "shows": shows}, open(OUT, "w", encoding="utf-8"), ensure_ascii=False)
    for s in shows:
        n = sum(len(x["episodes"]) for x in s["series"]) if s["kind"] == "series" else len(s["episodes"])
        print(s["title"], n, "episodes")
