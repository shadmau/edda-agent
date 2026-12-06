"""Agent. Reads the bot's events and the message folder, asks an LLM. Can only do two things:
set a wide window (control.add_window) and ask for a restart (checks.restart decides).
No chain key, never sets prices.

- Bot stopped: LLM looks at reason, recent events and prices and says if a restart is safe. If yes, ask
  checks.py after 1 min, then every 30 s while it's only waiting for prices or the bot process (max a day).
  No LLM answer (down, budget used) -> checks.py decides alone. Stops from while the agent was down are
  picked up on start.
- New message (text file in news_dir, e.g. from bot/feeds.py, optional `source:` / `url:` header lines):
  LLM says if it announces a risky time for a pair (earnings, venue maintenance). Window is only kept if it
  ends in the future, starts within ahead_days and is at most max_window_h long.

Works with any OpenAI-style chat completions endpoint. Without a key it only logs stops. LLM calls stop for
the rest of the UTC day once they cost max_usd_per_day (priced with price_per_m, in/out per 1M tokens).

usage: EDDA_LLM_KEY=... python -m bot.agent [settings.json]"""
import json
import os
import re
import sys
import time
import urllib.request
from datetime import datetime, timezone

from . import checks
from .control import add_window
from .files import add_event, read_json, tail, write_json

RETRY_S, GIVE_UP_S = 30, 86_400
NO_RESTART = ("stop command", "waiting for a start command")  # never override an operator stop
WAIT = ("prices are not back", "less than a minute", "the bot is not running", "the chain makes no blocks")  # checks.py reasons that clear by themselves

STOP_PROMPT = """You watch a bot that quotes prices for tokenized assets on a decentralized exchange.
It stopped. Decide whether starting it again is safe now. A stop because prices were missing for a while or
because of network errors is usually safe to restart once prices are back. Anything that points to a second
writer, a wrong price or lost control is not.
Answer in JSON: {"summary": "one sentence what happened", "restart": true or false, "why": "one sentence"}"""

NEWS_PROMPT = """You protect a market maker that quotes these pairs: {pairs}. The time now is {now} (UTC).
Read the message (it may hold several items). If it announces a time when prices of one of these pairs may jump or a
price source may fail
(earnings, a trading halt, a venue's maintenance, a large index event, a central bank decision, inflation data, a
company event such as a shareholder meeting), propose one window in which the bot should quote wide. If the message
suggests a window, use it unless it is clearly wrong. Otherwise propose none.
Answer in JSON: {{"window": null}} or {{"window": {{"pair": "one of the pairs, or null for all", "from": "ISO time UTC",
"to": "ISO time UTC", "title": "a few words", "reason": "one sentence"}}}}"""


class BudgetUsedUp(Exception):
    pass


def ask(cfg, system, user):
    """One LLM call. Returns (json answer, (tokens in, tokens out))."""
    body = {"model": cfg["model"], "response_format": {"type": "json_object"},
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
    body.update({k: cfg[k] for k in ("reasoning_effort", "max_completion_tokens", "temperature") if k in cfg})
    req = urllib.request.Request(cfg["url"], json.dumps(body).encode(), {
        "content-type": "application/json", "authorization": f"Bearer {os.environ.get(cfg['key_env'], '')}"})
    with urllib.request.urlopen(req, timeout=cfg.get("timeout_s", 30)) as r:
        out = json.load(r)
    used = out.get("usage") or {}
    return json.loads(out["choices"][0]["message"]["content"]), (used.get("prompt_tokens", 0), used.get("completion_tokens", 0))


def utc(text):
    t = datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    return (t if t.tzinfo else t.replace(tzinfo=timezone.utc)).timestamp()


class Agent:
    def __init__(self, s):
        self.s, self.dir, self.cfg = s, s.get("state", "state"), s.get("agent", {})
        self.pairs = [p["name"] for p in s["pairs"]]
        self.news_dir = self.cfg.get("news_dir") or os.path.join(self.dir, "news")
        self.model = bool(self.cfg.get("url") and os.environ.get(self.cfg.get("key_env", "")))
        self.memory_path = os.path.join(self.dir, "agent.json")
        self.memory = read_json(self.memory_path, {"news_seen": []})
        self.pending = None  # restart asked for by the LLM: {"reason", "stop_t"}

    def note(self, title, **fields):
        add_event(self.dir, "agent", title=title, **fields)

    def call(self, system, user):
        """ask() with daily budget, raises BudgetUsedUp when spent."""
        spend = self.memory.setdefault("spend", {})
        day = time.strftime("%Y-%m-%d", time.gmtime())
        if spend.get("day") != day:
            spend.update(day=day, usd=0.0, calls=0, noted=False)
        if spend["usd"] >= self.cfg.get("max_usd_per_day", 0.1):
            if not spend["noted"]:
                spend["noted"] = True
                write_json(self.memory_path, self.memory)
                self.note("Model budget for today used up", detail=f"{spend['usd']:.4f} $ in {spend['calls']} calls. "
                          "No model calls until 00:00 UTC: stops are not analysed, messages not read.")
            raise BudgetUsedUp()
        answer, (tokens_in, tokens_out) = ask(self.cfg, system, user)
        price_in, price_out = self.cfg.get("price_per_m", (0, 0))
        spend["usd"] += (tokens_in * price_in + tokens_out * price_out) / 1e6
        spend["calls"] += 1
        write_json(self.memory_path, self.memory)
        return answer

    def on_stop(self, e):
        if any(r in e["reason"] for r in NO_RESTART):
            return
        # technical stop (no price, errors, crash): LLM explains, checks.py decides
        technical = any(r in e["reason"] for r in checks.RESTARTABLE)
        if not self.model:
            self.note(f"Bot stopped: {e['reason']}", detail="No model configured, so no analysis.", action="restart wanted" if technical else "none")
            self.pending = {"reason": e["reason"], "stop_t": e["t"]} if technical else None
            return
        status = read_json(os.path.join(self.dir, "status.json"), {})
        recent = [x for x in tail(os.path.join(self.dir, "events.jsonl"), 40) if x["kind"] not in ("heartbeat",)][-20:]
        prices = [{k: p.get(k) for k in ("name", "fair", "refs", "mode_reason")} for p in status.get("pairs", [])]
        try:
            a = self.call(STOP_PROMPT, json.dumps({"stop_reason": e["reason"], "recent_events": recent, "prices": prices}))
            said, summary, why = bool(a.get("restart")), str(a["summary"])[:300], str(a.get("why", ""))[:300]
        except Exception as ex:
            # no answer shouldn't keep the bot off -> let checks.py decide like after a yes
            failed = "model budget of the day used up" if isinstance(ex, BudgetUsedUp) else f"model call failed: {type(ex).__name__}"
            self.note("Stop not analysed, the checks decide", detail=failed, action="restart wanted", reason=e["reason"])
            self.pending = {"reason": f"{e['reason']} (no model answer)", "stop_t": e["t"]}
            return
        restart = said or technical
        if technical and not said:
            why = f"{why} A technical stop: the checks restart the bot once the chain and prices are back.".strip()
        self.note(summary, detail=why, action="restart wanted" if restart else "no restart", reason=e["reason"])
        self.pending = {"reason": summary, "stop_t": e["t"]} if restart else None

    def try_restart(self, now):
        p = self.pending
        if not p or now - p["stop_t"] < checks.MIN_STOPPED_S + 5 or now - p.get("tried", 0) < RETRY_S:
            return
        p["tried"] = now
        why_not = checks.verdict(self.dir)
        if why_not is None:
            ok, why_not = checks.restart(self.dir, p["reason"], by="agent")
            if ok:
                self.pending = None
                return
        if any(x in why_not for x in WAIT) and now - p["stop_t"] < GIVE_UP_S:
            if p.get("waiting") != why_not:  # only note new reasons
                p["waiting"] = why_not
                self.note("Restart waits", detail=why_not, action="none")
            return
        self.pending = None
        self.note("Restart not possible", detail=why_not, action="none")

    def pick_up(self):
        """Stop that happened while the agent was down."""
        state = read_json(os.path.join(self.dir, "status.json"), {}).get("state") or {}
        if state.get("name") == "stopped" and state.get("reason"):
            self.on_stop({"t": state["since"], "kind": "stop", "reason": state["reason"]})

    def on_message(self, name, text):
        if not self.model:
            return
        head = dict(re.findall(r"^(source|url): *(.*)$", text[:1000], re.M))
        name = head.get("source", name)
        now = time.time()
        prompt = NEWS_PROMPT.format(pairs=", ".join(self.pairs), now=datetime.fromtimestamp(now, timezone.utc).isoformat(timespec="minutes"))
        try:
            w = self.call(prompt, text[:6000]).get("window")
        except BudgetUsedUp:
            return
        except Exception as ex:
            self.note("Message not read", detail=f"{name}: model call failed: {type(ex).__name__}")
            return
        if not w:
            self.note("Message read, no risk window", detail=name, action="none")
            return
        why_not = self.check_window(w, now)
        if why_not:
            self.note("Window proposal dropped", detail=f"{name}: {why_not}", action="none")
            return
        window = add_window(self.dir, str(w["title"])[:80], utc(w["from"]), utc(w["to"]), w.get("pair"),
                            str(w.get("reason", ""))[:300], by="agent", sources=[{"name": name, "url": head.get("url", "")}])
        self.note(f"Wide window: {window['title']}", detail=window["reason"], action="window", window=window["id"])

    def check_window(self, w, now):
        try:
            start, end = utc(w["from"]), utc(w["to"])
        except (KeyError, ValueError, TypeError):
            return "times not readable"
        if w.get("pair") not in self.pairs + [None]:
            return f"unknown pair {w.get('pair')}"
        if not start < end or end <= now:
            return "window is over or empty"
        if start > now + self.cfg.get("ahead_days", 7) * 86_400:
            return "starts too far ahead"
        if end - start > self.cfg.get("max_window_h", 24) * 3600:
            return "longer than allowed"
        return None

    def read_news(self):
        try:
            names = sorted(n for n in os.listdir(self.news_dir) if n.endswith(".txt"))
        except OSError:
            return
        for name in names:
            if name in self.memory["news_seen"]:
                continue
            self.memory["news_seen"].append(name)
            write_json(self.memory_path, self.memory)
            with open(os.path.join(self.news_dir, name), errors="replace") as f:
                self.on_message(name, f.read())

    def run(self):
        path = os.path.join(self.dir, "events.jsonl")
        offset = os.path.getsize(path) if os.path.exists(path) else 0
        self.note("Agent started." if self.model else "Agent started. No model configured.")
        self.pick_up()
        while True:
            if os.path.exists(path):
                with open(path, "rb") as f:
                    f.seek(offset)
                    chunk = f.read()
                done = chunk.rfind(b"\n") + 1  # half-written line, read next round
                offset += done
                for line in chunk[:done].splitlines():
                    e = json.loads(line)
                    if e["kind"] == "stop":
                        self.on_stop(e)
            self.try_restart(time.time())
            self.read_news()
            time.sleep(2)


if __name__ == "__main__":
    Agent(read_json(sys.argv[1] if len(sys.argv) > 1 else "bot/settings.json")).run()
