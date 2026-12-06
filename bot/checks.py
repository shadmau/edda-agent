"""Restart rules. The agent asks for a restart, this decides.

usage: python -m bot.checks [--reason TEXT] [--by NAME] [--state DIR]
Restart only if: the stop can clear by itself (no price, errors in a row, write not seen, crash),
at least 1 min passed, all pairs have fresh prices, the chain makes blocks, and less than restart_limit
restarts today (control.json, default 5). Anything else needs a person: foreign writer, base edge,
gas budget, stop command."""
import argparse
import json
import os
import time

from .control import command
from .files import add_event, read_json

RESTARTABLE = ("no fresh price", "errors in a row", "write not seen", "process restarted")
MIN_STOPPED_S = 60
MAX_BLOCK_AGE_S = 60  # no block for a minute -> chain is down


def restarts_today(state_dir):
    day = time.strftime("%Y-%m-%d", time.gmtime())
    try:
        with open(os.path.join(state_dir, "events.jsonl")) as f:
            return sum(1 for line in f if '"restart"' in line and json.loads(line)["kind"] == "restart"
                       and time.strftime("%Y-%m-%d", time.gmtime(json.loads(line)["t"])) == day)
    except OSError:
        return 0


def verdict(state_dir, now=None):
    """None if restart is ok, else the reason. now is only for tests."""
    now = now or time.time()
    status = read_json(os.path.join(state_dir, "status.json"))
    limit = read_json(os.path.join(state_dir, "control.json"), {}).get("restart_limit", 5)
    if not status or time.time() - status["t"] > 30:
        return "the bot is not running"
    state = status["state"]
    if state["name"] != "stopped":
        return "the bot is not stopped"
    if not any(r in (state["reason"] or "") for r in RESTARTABLE):
        return f"this stop needs a person: {state['reason']}"
    if now - state["since"] < MIN_STOPPED_S:
        return "stopped less than a minute ago"
    if any(not p.get("fair") for p in status["pairs"]):
        return "prices are not back"
    if "chain_block_t" in status and (status["chain_block_t"] is None or status["t"] - status["chain_block_t"] > MAX_BLOCK_AGE_S):
        return "the chain makes no blocks"
    if restarts_today(state_dir) >= limit:
        return f"restart limit of {limit} a day reached"
    return None


def restart(state_dir, reason, by="agent"):
    """Start the bot if allowed. Returns (started, why_not)."""
    why_not = verdict(state_dir)
    if why_not:
        add_event(state_dir, "restart_refused", by=by, reason=reason, why=why_not)
        return False, why_not
    add_event(state_dir, "restart", by=by, reason=reason)
    command(state_dir, "start", by=by)
    return True, None


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--reason", default="asked by hand")
    ap.add_argument("--by", default="user")
    ap.add_argument("--state", default="state")
    a = ap.parse_args()
    print(restart(a.state, a.reason, a.by))
