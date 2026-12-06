"""Polls a few outside sources and writes new items as text files into the agent's message folder.

Sources: Finnhub company news + earnings next 7 days (free key, 1 req/s, we only call a few times an hour),
Lighter status RSS, Hyperliquid statuspage, calendar file of scheduled events (once < ahead_days away).
Each source every every_s. Already seen items are skipped, on the
first run only the last 3 days count. All new items of one poll go into one file -> one LLM call
(with `each`: one file per item, the agent sets one window per file).
Last ok / error per source goes to feeds_status.json for the page.

usage: FINNHUB_KEY=... python -m bot.feeds [settings.json]"""
import json
import os
import re
import sys
import time
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import urlencode

from .files import read_json, write_json

FIRST_LOOK_S = 3 * 86_400
MAX_ITEMS = 15  # per file
SEEN = 500  # ids kept per source
HOURS = {"bmo": "before the US market opens", "amc": "after the US market closes", "dmh": "during US market hours"}


def fetch(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"user-agent": "Mozilla/5.0"}), timeout=15) as r:
        return r.read()


def plain(html):
    return " ".join(re.sub(r"<[^>]+>", " ", html or "").split())


def iso(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


def finnhub(path, key, **query):
    time.sleep(1.1)  # free key: 1 req/s
    return json.loads(fetch(f"https://finnhub.io/api/v1/{path}?{urlencode(dict(query, token=key))}"))


def finnhub_news(src, key):
    today = datetime.now(timezone.utc)
    out = finnhub("company-news", key, symbol=src["symbol"], **{"from": f"{today - timedelta(days=1):%Y-%m-%d}", "to": f"{today:%Y-%m-%d}"})
    return [{"id": str(x["id"]), "t": x["datetime"], "title": x["headline"], "text": "", "url": x.get("url", "")} for x in out]


def finnhub_earnings(src, key):
    today = datetime.now(timezone.utc)
    out = finnhub("calendar/earnings", key, symbol=src["symbol"], **{"from": f"{today:%Y-%m-%d}", "to": f"{today + timedelta(days=7):%Y-%m-%d}"})
    return [{"id": f"{x['symbol']}-{x['date']}", "t": time.time(), "url": "https://finnhub.io/docs/api/earnings-calendar",
             "title": f"{x['symbol']} reports earnings on {x['date']}, {HOURS.get(x.get('hour'), 'time of day not given')}",
             "text": f"Quarter {x.get('quarter')} of {x.get('year')}."} for x in out.get("earningsCalendar", [])]


def rss(src, key):
    out = []
    for item in ET.fromstring(fetch(src["url"])).iter("item"):
        title, when = plain(item.findtext("title")), item.findtext("pubDate") or ""
        out.append({"id": item.findtext("guid") or f"{title} {when}", "t": parsedate_to_datetime(when).timestamp() if when else time.time(),
                    "title": title, "text": plain(item.findtext("description"))[:600], "url": item.findtext("link") or src["url"]})
    return out


def statuspage(src, key):
    page, out = json.loads(fetch(src["url"])), []
    for kind, items in (("Incident", page.get("incidents", [])), ("Maintenance", page.get("scheduled_maintenances", []))):
        for x in items:
            planned = f", planned {x['scheduled_for']} to {x['scheduled_until']}" if x.get("scheduled_for") else ""
            out.append({"id": f"{x['id']} {x['updated_at']}", "t": datetime.fromisoformat(x["updated_at"].replace("Z", "+00:00")).timestamp(),
                        "title": f"{kind}: {x['name']} ({x['status']}{planned})",
                        "text": plain((x.get("incident_updates") or [{}])[0].get("body"))[:600], "url": x.get("shortlink") or src["url"]})
    return out


def calendar(src, key):
    now, out = time.time(), []
    with open(src["file"]) as f:
        events = json.load(f)
    for x in events:
        at, start, end = (datetime.fromisoformat(x[k].replace("Z", "+00:00")).timestamp() for k in ("at", "from", "to"))
        if end > now and at < now + src.get("ahead_days", 7) * 86_400:
            out.append({"id": x["id"], "t": at, "title": x["title"], "url": x["url"], "source": x["source"],
                        "text": f"Scheduled. Pair: {x['pair'] or 'all pairs'}. Suggested wide window: {iso(start)} to {iso(end)}. "
                                f"{x.get('note', '')}".strip()})
    return out


KINDS = {"finnhub_news": finnhub_news, "finnhub_earnings": finnhub_earnings, "rss": rss, "statuspage": statuspage,
         "calendar": calendar}


class Feeds:
    def __init__(self, s):
        cfg = s.get("feeds", {})
        self.dir, self.sources = s.get("state", "state"), cfg.get("sources", [])
        self.key = os.environ.get(cfg.get("finnhub_key_env", "FINNHUB_KEY"), "")
        self.news_dir = s.get("agent", {}).get("news_dir") or os.path.join(self.dir, "news")
        self.path = os.path.join(self.dir, "feeds.json")
        self.memory = read_json(self.path, {})
        self.due, self.health = {}, {}

    def look(self, src, now):
        """Poll one source, write a file if there's something new. Returns number of new items."""
        items = KINDS[src["type"]](src, self.key)
        mem = self.memory.setdefault(src["id"], {"seen": [], "first": True})
        new = [x for x in items if x["id"] not in mem["seen"] and (not mem["first"] or x["t"] > now - FIRST_LOOK_S)]
        mem["seen"] = (mem["seen"] + [x["id"] for x in items if x["id"] not in mem["seen"]])[-SEEN:]
        mem["first"] = False
        new = sorted(new, key=lambda x: x["t"])[-MAX_ITEMS:]
        os.makedirs(self.news_dir, exist_ok=True)
        for i, group in enumerate([[x] for x in new] if src.get("each") else [new] if new else []):
            body = "\n\n".join(f"{x['title']} ({iso(x['t'])})\n{x['text']}".strip() for x in group)
            name = f"{int(now)}-{src['id']}{f'-{i}' if src.get('each') else ''}.txt"
            with open(os.path.join(self.news_dir, name), "w") as f:
                f.write(f"source: {group[-1].get('source') or src['name']}\nurl: {group[-1]['url'] or src.get('url', '')}\n\n{body}\n")
        write_json(self.path, self.memory)
        return len(new)

    def run(self):
        sources = [x for x in self.sources if self.key or not x["type"].startswith("finnhub")]
        print(f"{iso(time.time())} feeds: {', '.join(x['id'] for x in sources)}" + ("" if self.key else " (no Finnhub key)"), flush=True)
        while True:
            now = time.time()
            for src in sources:
                if now < self.due.get(src["id"], 0):
                    continue
                self.due[src["id"]] = now + src["every_s"]
                try:
                    n = self.look(src, now)
                    self.health.setdefault(src["id"], {})["ok_t"] = round(now)
                    if n:
                        print(f"{iso(now)} {src['id']}: {n} new", flush=True)
                except Exception as e:
                    self.health.setdefault(src["id"], {})["err_t"] = round(now)
                    print(f"{iso(now)} {src['id']}: {type(e).__name__}: {str(e)[:150]}", flush=True)
                write_json(os.path.join(self.dir, "feeds_status.json"), {"t": round(now), "sources": [
                    {"id": x["id"], "name": x["name"], "page": x.get("page", ""), "every_s": x["every_s"], **self.health.get(x["id"], {})}
                    for x in sources]})
            time.sleep(10)


if __name__ == "__main__":
    Feeds(read_json(sys.argv[1] if len(sys.argv) > 1 else "bot/settings.json")).run()
