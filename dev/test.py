"""Tests without a chain: margin holds for all prices in both token orders, bot tells its own writes
apart from a lagging read and a foreign write.

usage: python dev/test.py"""
import json
import os
import random
import sys
import tempfile
import time
from fractions import Fraction

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from bot.quote import DATA_BITS, Pair, build_word, field_of  # noqa: E402

QUOTE = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"
random.seed(1)
# (token, sqrt of the base price): one token above the quote token, one below, both at about 448 per token
for token, sqrt_base in (("0xe93237C50D904957Cf27E7B1133b510C669c2e74", 0xB8825EDD267DC800000000000000),
                         ("0x1111111111111111111111111111111111111111", int(2**96 * 448.2e-12**0.5))):
    pair = Pair(token, QUOTE, 18, 6, sqrt_base, 0)
    base, slack = float(pair.k), 0
    for _ in range(3000):
        fair = base * (1 + random.uniform(-0.07, 0.07))
        margin = Fraction(random.choice([20, 50, 100, 101]), 10_000)
        field = pair.field(fair, margin)
        bid, ask = pair.quote(field)
        assert bid <= Fraction(fair) * (1 - margin) and ask >= Fraction(fair) * (1 + margin)
        slack = max(slack, float(1 - bid / (Fraction(fair) * (1 - margin))) * 1e4)
        assert field_of(build_word([pair], [field]), 0) == field
    assert pair.field(base * 1.10, Fraction(50, 10_000)) is None      # outside the index range
    assert pair.field(base, Fraction(103, 10_000)) is None            # spread does not fit into 10 bits
    print(f"token is currency{0 if pair.token_is_0 else 1}: 3000 prices ok, bid at most {slack:.2f} bp below the cap")
try:
    build_word([pair], [0])
    sys.exit("an empty field was accepted")
except ValueError:
    print("empty field rejected")

os.environ["EDDA_KEY"] = "0x" + "11" * 32
from bot.updater import Bot, Stop  # noqa: E402

with open(os.path.join(os.path.dirname(__file__), "..", "bot", "settings.example.json")) as f:
    bot = Bot(dict(json.load(f), state=tempfile.mkdtemp()))
bot.state, bot.seen = "quoting", 200 << DATA_BITS | 5
bot.track(100 << DATA_BITS | 7, time.time())  # a read node that trails behind
assert bot.seen == 200 << DATA_BITS | 5 and bot.state == "quoting"
print("older word from a late read node ignored")
try:
    bot.track(300 << DATA_BITS | 9, time.time())
    sys.exit("a foreign write was accepted")
except Stop:
    print("newer word that the bot did not send: stop")


class Busy:  # a node that still holds the first transaction and refuses the same one again
    address, calls = bot.me, 0

    def write_word(self, word):
        Busy.calls += 1
        if Busy.calls > 1:
            raise RuntimeError("eth_sendRawTransaction: already known")
        return "0xaa"


class Market:
    mode, fair, field = "normal", 100.0, 0x7DC000 | 8192
    pair = Pair("0xe93237C50D904957Cf27E7B1133b510C669c2e74", QUOTE, 18, 6, 0xB8825EDD267DC800000000000000, 0)


Market.quoted = (100.0, bot.margin(Market))


bot.sender, bot.markets, bot.max_age, now = Busy(), [Market()], 300, time.time()
bot.sent, bot.pending, bot.seen = {}, None, int(now - 250) << DATA_BITS | Market.field
bot.write(now)                                  # heartbeat is due
assert bot.pending == Market.field and Busy.calls == 1
try:
    bot.track(bot.seen, now + 21)               # not on chain after the timeout
    sys.exit("a lost write was not noticed")
except RuntimeError:
    pass
bot.write(now + 22)                             # the retry is refused as a duplicate: not an error, wait again
assert bot.pending == Market.field and bot.sent[Market.field]["hash"] == "0xaa" and Busy.calls == 2
bot.sender.receipt = lambda tx: None
bot.track(int(now + 30) << DATA_BITS | Market.field, now + 30)
assert bot.pending is None and bot.today()["heartbeats"] == 1
print("retry of a write the node still holds: waits, then books it once")

# a taker sells 2 tokens for 890 of the quote currency: the liquidity bought, at 445 per token
for token, a_token, a_quote in (("0xe93237C50D904957Cf27E7B1133b510C669c2e74", "amount1", "amount0"),
                                ("0x1111111111111111111111111111111111111111", "amount0", "amount1")):
    pair = Pair(token, QUOTE, 18, 6, 2**96, 0)
    amounts = {a_token: -2 * 10**18, a_quote: 890 * 10**6}
    assert pair.fill(amounts["amount0"], amounts["amount1"]) == ("buy", 2.0, 445.0)
    assert pair.fill(-amounts["amount0"], -amounts["amount1"]) == ("sell", 2.0, 445.0)
print("swap amounts read from the liquidity's side, both token orders")

# the day's book: buy 2 at 445, sell 1 at 450; at a fair of 448 that is 1 token and -440 cash, P&L +8
m = Market()
m.qty = m.cash = 0.0
bot.book(m, "buy", 2.0, 445.0)
bot.book(m, "sell", 1.0, 450.0)
assert (m.qty, m.cash) == (1.0, -440.0) and m.cash + m.qty * 448.0 == 8.0
print("book of the day from fills")

# after a restart the day's writes and gas come back from the event log, so the gas budget holds
with open(os.path.join(os.path.dirname(__file__), "..", "bot", "settings.example.json")) as f:
    again = Bot(dict(json.load(f), state=tempfile.mkdtemp()))
now = time.time()
with open(os.path.join(again.dir, "events.jsonl"), "w") as f:
    for t, kind, gas, fee in ((now - 86_400 * 2, "update", 30_000, 1e-6), (now - 60, "update", 26_914, 5e-7),
                              (now - 30, "heartbeat", 26_914, 5e-7), (now - 10, "update", 26_914, 6e-7)):
        f.write(json.dumps({"t": t, "kind": kind, "gas_used": gas, "fee_eth": fee}) + "\n")
    f.write(json.dumps({"t": now - 5, "kind": "boot"}) + "\n")
again.load_book()
d = again.today()
if time.strftime("%Y-%m-%d", time.gmtime(now - 60)) == d["date"]:  # not across midnight
    assert (d["updates"], d["heartbeats"], d["gas_used"]) == (2, 1, 80_742) and abs(d["fee_eth"] - 1.6e-6) < 1e-12, d
print("day counts and gas rebuilt from the event log after a restart")

# agent, against a fake LLM
import http.server  # noqa: E402
import threading  # noqa: E402

from bot import agent as A  # noqa: E402
from bot.files import read_json, write_json  # noqa: E402

ANSWERS = {}


class FakeModel(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        system, user = body["messages"][0]["content"], body["messages"][1]["content"]
        assert self.headers["authorization"] == "Bearer test-key" and body["response_format"]["type"] == "json_object"
        answer = ANSWERS["stop"] if "It stopped" in system else ANSWERS[next(k for k in ANSWERS if k in user)]
        if answer is None:  # the model is down
            return self.send_error(500)
        out = json.dumps({"choices": [{"message": {"content": json.dumps(answer)}}],
                          "usage": {"prompt_tokens": 1000, "completion_tokens": 100}}).encode()
        self.send_response(200)
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def log_message(self, *a):
        pass


model = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeModel)
threading.Thread(target=model.serve_forever, daemon=True).start()
os.environ["EDDA_LLM_KEY"] = "test-key"
state = tempfile.mkdtemp()
with open(os.path.join(os.path.dirname(__file__), "..", "bot", "settings.example.json")) as f:
    s = json.load(f)
s.update(state=state, agent=dict(s["agent"], url=f"http://127.0.0.1:{model.server_port}/v1/chat/completions"))
ag = A.Agent(s)
events = lambda: [json.loads(x) for x in open(os.path.join(state, "events.jsonl"))]  # noqa: E731
iso = lambda t: datetime.fromtimestamp(t, timezone.utc).isoformat()  # noqa: E731
from datetime import datetime, timezone  # noqa: E402

now = time.time()
os.makedirs(ag.news_dir)
ANSWERS["earnings"] = {"window": {"pair": "MSFT/USDG", "from": iso(now + 3600), "to": iso(now + 3 * 3600),
                                  "title": "MSFT earnings", "reason": "results after the close"}}
ANSWERS["weather"] = {"window": None}
ANSWERS["three days"] = {"window": {"pair": None, "from": iso(now), "to": iso(now + 3 * 86400), "title": "long", "reason": "x"}}
ANSWERS["moon"] = {"window": {"pair": "MOON/USDG", "from": iso(now), "to": iso(now + 600), "title": "x", "reason": "x"}}
for name, text in (("1.txt", "Microsoft earnings call today"), ("2.txt", "weather report"),
                   ("3.txt", "maintenance for three days"), ("4.txt", "moon token listing")):
    open(os.path.join(ag.news_dir, name), "w").write(text)
ag.read_news()
ag.read_news()  # a second look reads nothing again
windows = read_json(os.path.join(state, "control.json"))["windows"]
assert len(windows) == 1 and windows[0]["pair"] == "MSFT/USDG" and windows[0]["by"] == "agent"
assert abs(windows[0]["from"] - (now + 3600)) < 1 and abs(windows[0]["to"] - (now + 3 * 3600)) < 1
titles = [e.get("title") for e in events() if e["kind"] == "agent"]
assert titles.count("Window proposal dropped") == 2 and "Message read, no risk window" in titles
print("agent: a message becomes a window; no window, too long and unknown pair are dropped; read once")

# a stop: the model wants a restart, checks.py decides when
ANSWERS["stop"] = {"summary": "Prices were missing for 20 s.", "restart": True, "why": "both feeds are back"}
stop = {"t": now - 70, "kind": "stop", "reason": "MSFT/USDG: no fresh price"}
write_json(os.path.join(state, "status.json"), {"t": time.time(), "state": {"name": "stopped", "reason": stop["reason"],
           "since": stop["t"]}, "pairs": [{"name": "MSFT/USDG", "fair": 448.0}]})
ag.on_stop(stop)
ag.try_restart(time.time())
control = read_json(os.path.join(state, "control.json"))
assert control["run"] and control["run_by"] == "agent" and ag.pending is None
assert [e for e in events() if e["kind"] == "restart" and e["by"] == "agent"]
ANSWERS["stop"] = {"summary": "Someone else wrote the word.", "restart": False, "why": "a second writer"}
ag.on_stop({"t": now, "kind": "stop", "reason": "word 0 was written by someone else"})
assert ag.pending is None and events()[-1]["action"] == "no restart"
n = len(events())
ag.on_stop({"t": now, "kind": "stop", "reason": "stop command"})
assert len(events()) == n
print("agent: restart wish goes through checks.py; no wish after a foreign write; the operator's stop is left alone")

# a technical stop comes back even when the model says no, but only once the chain makes blocks again
ANSWERS["stop"] = {"summary": "Writes were not seen on chain.", "restart": False, "why": "state is uncertain"}
outage = {"t": time.time() - 70, "kind": "stop", "reason": "30 errors in a row, last: RuntimeError: write not seen on chain"}
write_json(os.path.join(state, "control.json"), dict(read_json(os.path.join(state, "control.json")), run=False))
write_json(os.path.join(state, "status.json"), {"t": time.time(), "chain_block_t": time.time() - 600, "state": {"name": "stopped",
           "reason": outage["reason"], "since": outage["t"]}, "pairs": [{"name": "MSFT/USDG", "fair": 448.0}]})
ag.on_stop(outage)
assert ag.pending and events()[-1]["action"] == "restart wanted" and "checks restart" in events()[-1]["detail"]
ag.try_restart(time.time())
assert ag.pending and events()[-1]["title"] == "Restart waits" and events()[-1]["detail"] == "the chain makes no blocks"
write_json(os.path.join(state, "status.json"), dict(read_json(os.path.join(state, "status.json")), t=time.time(), chain_block_t=time.time() - 1))
ag.pending.pop("tried", None)
ag.try_restart(time.time())
assert ag.pending is None and read_json(os.path.join(state, "control.json"))["run"]
print("agent: a technical stop restarts despite a model no, after the chain makes blocks again")

# the day's model budget: 1000 + 100 tokens at 1 $ / 5 $ per million is 0.0015 $ a call; 0.004 $ allows three calls
spent = ag.memory["spend"]
assert spent["calls"] == 7 and abs(spent["usd"] - 7 * 0.0015) < 1e-9, spent
cheap = A.Agent(dict(s, agent=dict(s["agent"], max_usd_per_day=0.004)))
cheap.memory = {"news_seen": []}
for _ in range(5):
    cheap.on_stop({"t": now, "kind": "stop", "reason": "MSFT/USDG: no fresh price"})
assert cheap.memory["spend"]["calls"] == 3
assert [e.get("title") for e in events()].count("Model budget for today used up") == 1
print("agent: model calls stop for the day once the budget is spent, noted once")

# no answer from the model: the checks decide; while prices are missing the agent waits, with one note
ANSWERS["stop"] = None
gone = {"t": time.time() - 70, "kind": "stop", "reason": "MSFT/USDG: no fresh price"}
write_json(os.path.join(state, "control.json"), dict(read_json(os.path.join(state, "control.json")), run=False))
write_json(os.path.join(state, "status.json"), {"t": time.time(), "state": {"name": "stopped", "reason": gone["reason"],
           "since": gone["t"]}, "pairs": [{"name": "MSFT/USDG", "fair": None}]})
waits = [e.get("title") for e in events()].count("Restart waits")
ag.on_stop(gone)
assert ag.pending and "no model answer" in ag.pending["reason"] and events()[-1]["title"] == "Stop not analysed, the checks decide"
for _ in range(3):
    ag.pending.pop("tried", None)
    ag.try_restart(time.time())
assert ag.pending and [e.get("title") for e in events()].count("Restart waits") == waits + 1
status = read_json(os.path.join(state, "status.json"))
write_json(os.path.join(state, "status.json"), dict(status, t=time.time(), pairs=[{"name": "MSFT/USDG", "fair": 448.0}]))
ag.pending.pop("tried", None)
ag.try_restart(time.time())
assert ag.pending is None and read_json(os.path.join(state, "control.json"))["run"]
print("agent: without a model answer the checks decide; it waits for prices with one note, then restarts")

# a stop from before the agent started is picked up
ANSWERS["stop"] = {"summary": "Prices were missing.", "restart": True, "why": "feeds are back"}
late = A.Agent(s)
late.pick_up()
assert late.pending and late.pending["reason"] == "Prices were missing."
print("agent: a stop that happened while it was down is picked up at start")

# feeds: first look keeps only the last 3 days, later looks only new items; one file per look, with source and link
import email.utils  # noqa: E402
import bot.feeds as F  # noqa: E402
pages = {}
F.fetch = lambda url: pages[url]
rss = lambda items: ("<rss><channel>" + "".join(  # noqa: E731
    f"<item><title>{t}</title><guid>{g}</guid><link>https://status.example/{g}</link>"
    f"<pubDate>{email.utils.formatdate(w, usegmt=True)}</pubDate><description>&lt;p&gt;{t} details&lt;/p&gt;</description></item>"
    for g, t, w in items) + "</channel></rss>").encode()
fs = F.Feeds({"state": tempfile.mkdtemp(), "feeds": {"sources": [
    {"id": "lighter", "type": "rss", "name": "Lighter status", "url": "rss", "every_s": 300},
    {"id": "hl", "type": "statuspage", "name": "Hyperliquid status", "url": "sp", "every_s": 300},
    {"id": "news", "type": "finnhub_news", "name": "Finnhub news", "symbol": "MSFT", "every_s": 1800}]}})
lighter, hl, news = fs.sources
pages["rss"] = rss([("a", "Outage last month", now - 30 * 86400), ("b", "Network upgrade on Sunday", now - 3600)])
assert fs.look(lighter, now) == 1 and fs.look(lighter, now + 1) == 0
pages["rss"] = rss([("a", "Outage last month", now - 30 * 86400), ("b", "Network upgrade on Sunday", now - 3600), ("c", "Outage", now)])
assert fs.look(lighter, now + 2) == 1
first = open(os.path.join(fs.news_dir, f"{int(now)}-lighter.txt")).read()
assert first.startswith("source: Lighter status\nurl: https://status.example/b\n") and "Network upgrade on Sunday details" in first
pages["sp"] = json.dumps({"incidents": [], "scheduled_maintenances": [{"id": "m1", "updated_at": "2026-12-06T10:00:00Z",
    "name": "L1 upgrade", "status": "scheduled", "scheduled_for": "2026-12-08T07:00:00Z", "scheduled_until": "2026-12-08T07:30:00Z",
    "incident_updates": [{"body": "Trading paused"}], "shortlink": "https://stspg.io/m1"}]}).encode()
fs.memory["hl"] = {"seen": [], "first": False}
assert fs.look(hl, now) == 1 and "planned 2026-12-08T07:00:00Z to 2026-12-08T07:30:00Z" in open(os.path.join(fs.news_dir, f"{int(now)}-hl.txt")).read()
F.fetch = lambda url: json.dumps([{"id": 7, "datetime": now - 60, "headline": "Microsoft beats", "url": "https://n.example/7"}]).encode()
assert fs.look(news, now) == 1 and fs.look(news, now + 1) == 0
print("feeds: old history skipped on the first look, only new items later, one file per look with source and link")

cal = os.path.join(tempfile.mkdtemp(), "calendar.json")
at = lambda h: datetime.fromtimestamp(time.time() + h * 3600, timezone.utc).isoformat()  # noqa: E731
json.dump([{"id": "fomc", "title": "FOMC", "pair": None, "at": at(48), "from": at(47.75), "to": at(49.5), "source": "Federal Reserve", "url": "https://fed.example"},
           {"id": "agm", "title": "AGM", "pair": "MSFT/USDG", "at": at(24), "from": at(23.75), "to": at(25), "source": "Microsoft", "url": "https://ms.example"},
           {"id": "later", "title": "Later", "pair": None, "at": at(24 * 9), "from": at(24 * 9), "to": at(24 * 9 + 1), "source": "X", "url": "https://x.example"},
           {"id": "over", "title": "Over", "pair": None, "at": at(-3), "from": at(-3), "to": at(-2), "source": "X", "url": "https://x.example"}], open(cal, "w"))
F.fetch = lambda url: b""
fc = F.Feeds({"state": tempfile.mkdtemp(), "feeds": {"sources": [{"id": "cal", "type": "calendar", "name": "Event calendar", "file": cal, "every_s": 3600, "each": True}]}})
assert fc.look(fc.sources[0], now) == 2 and fc.look(fc.sources[0], now + 1) == 0
files = sorted(os.listdir(fc.news_dir))
texts = [open(os.path.join(fc.news_dir, n)).read() for n in files]
assert len(files) == 2 and texts[0].startswith("source: Microsoft\nurl: https://ms.example\n") and "Suggested wide window" in texts[0]
assert texts[1].startswith("source: Federal Reserve\nurl: https://fed.example\n") and "all pairs" in texts[1]
print("feeds: calendar events within 7 days, one message each with their own source; past and far events left out")

import bot.uniswap as U  # noqa: E402
USDG, TOK = "0xusd", "0xtok"
U.quote = lambda key, chain, t_in, t_out, amount: (amount * 10**12 // 450 if t_in == USDG else amount * 449 // 10**12)
got = U.prices("k", 4663, USDG, 6, [("MSFT/USDG", TOK, 18)], 100)["MSFT/USDG"]
assert abs(got["buy"] - 450) < 1e-3 and abs(got["sell"] - 449) < 1e-3, got
print("uniswap: buy and sell price per token from two quotes of 100 $")

# the agent takes source and link from such a file into its window
ANSWERS["upgrade"] = {"window": {"pair": None, "from": iso(now + 3600), "to": iso(now + 5400), "title": "Lighter upgrade", "reason": "x"}}
ag.on_message("x.txt", "source: Lighter status\nurl: https://status.example/b\n\nNetwork upgrade on Sunday")
assert read_json(os.path.join(state, "control.json"))["windows"][-1]["sources"] == [{"name": "Lighter status", "url": "https://status.example/b"}]
print("agent: a window carries the source and link of the message")
model.shutdown()
