#!/usr/bin/env python3
"""Builds data/catalog.json: shows -> series -> episodes. Run: python3 tools/build_catalog.py"""
import hashlib, json, re, subprocess, sys, html, email.utils, datetime, urllib.request, os
import xml.etree.ElementTree as ET
from urllib.parse import urlsplit
from concurrent.futures import ThreadPoolExecutor
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "catalog.json")
CLIPS_OUT = os.path.join(ROOT, "data", "dalyot-clips.json")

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

DALYOT_RSS = "https://103fm.maariv.co.il/rss/mediarss.aspx?programId=59"

def dalyot_clips(xml, full_audio):
    """Official individually playable clips, not timestamps in the full program."""
    clips = {}
    for item in ET.fromstring(xml).findall("./channel/item"):
        enclosure = item.find("enclosure")
        audio = enclosure.get("url", "") if enclosure is not None else ""
        title = (item.findtext("title") or "").strip()
        source = (item.findtext("link") or "").strip()
        media = urlsplit(audio)
        if (media.scheme != "https" or media.hostname != "103files.streamgates.net"
                or audio in full_audio or title.startswith("התוכנית המלאה") or not title):
            continue
        date = email.utils.parsedate_to_datetime(item.findtext("pubDate")).date().isoformat()
        key = "103clip_" + hashlib.sha256(audio.encode()).hexdigest()[:16]
        desc = " ".join(html.unescape(re.sub(r"<[^>]+>", " ", item.findtext("description") or "")).split())
        clips[key] = {"id": key, "title": title, "date": date, "audio": audio, "summary": desc[:360],
                      "link": source if urlsplit(source).scheme == "https" and urlsplit(source).hostname == "103fm.maariv.co.il" else ""}
    return sorted(clips.values(), key=lambda c: c["date"], reverse=True)

def build_dalyot():
    """Merge the publisher's full-show feed with explicitly titled full shows in its regular feed."""
    eps = {}
    for url, full_only in ((DALYOT_RSS + "&fullMedia=1", True), (DALYOT_RSS, False)):
        try:
            xml = urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=60).read()
            items = ET.fromstring(xml).findall("./channel/item")
        except Exception as ex:
            if full_only:
                raise
            print("103FM regular feed unavailable, keeping full-show feed:", ex, file=sys.stderr)
            continue
        for item in items:
            title = (item.findtext("title") or "").strip()
            if not full_only and not title.startswith("התוכנית המלאה"):
                continue
            enclosure = item.find("enclosure")
            audio = enclosure.get("url", "") if enclosure is not None else ""
            media = urlsplit(audio)
            if not title or media.scheme != "https" or media.hostname != "103files.streamgates.net":
                continue
            dt = email.utils.parsedate_to_datetime(item.findtext("pubDate"))
            e = {"id": "103_" + re.sub(r"\W", "", media.path.split("/")[-1].rsplit(".", 1)[0]), "title": title,
                 "date": dt.strftime("%Y-%m-%d"), "audio": audio, "duration": None}
            if not full_only and any(x["date"] == e["date"] for x in eps.values()):
                continue
            eps.setdefault(e["id"], e)
    eps = sorted(eps.values(), key=lambda e: e["date"], reverse=True)
    for e in eps:
        if not re.search(r"\d{4}", e["title"]): e["title"] = "%s – %s" % (e["title"], e["date"])
    return {"id": "dalyot", "title": "מיכל דליות", "subtitle": "103FM · התוכנית המלאה", "kind": "flat",
            "cover": "https://103fm.maariv.co.il/download/programs/imgNew_59.jpg", "source": "103fm", "episodes": eps}


if __name__ == "__main__":
    try:
        with open(OUT, encoding="utf-8") as f:
            previous = {s["id"]: s for s in json.load(f)["shows"]}
    except (OSError, ValueError, KeyError):
        previous = {}
    shows = []
    for sid, fn in (("abraham", build_abraham), ("dalyot", build_dalyot)):
        try:
            show = fn()
            if not (show.get("series") or show.get("episodes")):
                raise ValueError("empty catalog")
        except Exception as ex:
            print("Keeping previous catalog for", sid, ex, file=sys.stderr)
            show = previous.get(sid)
            if not show:
                raise
        if sid == "dalyot":
            try:
                xml = urllib.request.urlopen(urllib.request.Request(DALYOT_RSS, headers={"User-Agent": "Mozilla/5.0"}), timeout=25).read()
                clips = dalyot_clips(xml, {e["audio"] for e in show["episodes"]})
                if not clips:
                    raise ValueError("empty clips catalog")
                with open(CLIPS_OUT + ".tmp", "w", encoding="utf-8") as f:
                    json.dump(clips, f, ensure_ascii=False, separators=(",", ":"))
                os.replace(CLIPS_OUT + ".tmp", CLIPS_OUT)
            except Exception as ex:
                print("Keeping previous 103FM clips:", ex, file=sys.stderr)
        shows.append(show)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump({"generated": datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None).isoformat() + "Z", "shows": shows}, open(OUT, "w", encoding="utf-8"), ensure_ascii=False)
    for s in shows:
        n = sum(len(x["episodes"]) for x in s["series"]) if s["kind"] == "series" else len(s["episodes"])
        print(s["title"], n, "episodes")
