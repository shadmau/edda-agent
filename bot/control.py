"""Bot commands, written to control.json.

usage: python -m bot.control start|stop|wide|normal [--by NAME] [--state DIR]
       python -m bot.control window --title TEXT [--pair NAME] [--in MIN] --minutes MIN [--reason TEXT]
A window makes one pair (or all pairs without --pair) quote wide for its duration."""
import argparse
import os
import time

from .files import add_event, read_json, write_json

KEEP_S = 86_400  # keep ended windows a day for the page


def command(state_dir, cmd, by="user"):
    path = os.path.join(state_dir, "control.json")
    control = read_json(path, {})
    if cmd in ("start", "stop"):
        control.update(run=cmd == "start", run_t=time.time(), run_by=by)
    else:
        control.update(mode=cmd, mode_t=time.time(), mode_by=by)
    write_json(path, control)
    add_event(state_dir, "command", cmd=cmd, by=by)


def add_window(state_dir, title, start, end, pair=None, reason=None, by="user", sources=None):
    path = os.path.join(state_dir, "control.json")
    control = read_json(path, {})
    now = time.time()
    window = {"id": f"w{int(now * 1000)}", "pair": pair, "from": start, "to": end, "title": title, "reason": reason,
              "by": by, "sources": sources or []}
    control["windows"] = [w for w in control.get("windows", []) if w["to"] > now - KEEP_S] + [window]
    write_json(path, control)
    add_event(state_dir, "window", **window)
    return window


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["start", "stop", "wide", "normal", "window"])
    ap.add_argument("--by", default="user")
    ap.add_argument("--state", default="state")
    ap.add_argument("--title")
    ap.add_argument("--pair")
    ap.add_argument("--reason")
    ap.add_argument("--in", dest="start_in", type=float, default=0, help="minutes from now")
    ap.add_argument("--minutes", type=float)
    a = ap.parse_args()
    if a.cmd == "window":
        if not a.title or not a.minutes:
            ap.error("window needs --title and --minutes")
        start = time.time() + a.start_in * 60
        add_window(a.state, a.title, start, start + a.minutes * 60, a.pair, a.reason, a.by)
    else:
        command(a.state, a.cmd, a.by)
