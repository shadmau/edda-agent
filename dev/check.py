"""End-to-end check on a local fork: bot, agent and page, takes ~2 min.

usage: python dev/check.py
Prices come from a file so it's deterministic. Results are read from the hook, not the bot."""
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.chdir(ROOT)
sys.path.insert(0, ROOT)
import dev.fork as fork  # noqa: E402
from bot import checks  # noqa: E402
from bot.chain import Hook, Rpc, Sender, token_info  # noqa: E402
from bot.control import add_window, command, set_value  # noqa: E402
from bot.files import read_json, write_json  # noqa: E402
from bot.quote import DATA_BITS, Pair  # noqa: E402

STATE, PORT, FORK_PORT, MAX_AGE = "state/check", 8795, 8556, 20
OPERATOR_PORT = 8799
failed = []


def check(ok, text):
    print(("  ok    " if ok else "  FAIL  ") + text, flush=True)
    if not ok:
        failed.append(text)


def wait(cond, seconds):
    end = time.time() + seconds
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.3)
    return False


def http(path):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}{path}", timeout=3) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, b""


def post(port, body, header=True):
    """An operator action as the page sends it."""
    headers = {"content-type": "application/json", **({"x-edda": "1"} if header else {})}
    req = urllib.request.Request(f"http://127.0.0.1:{port}/act", json.dumps(body).encode(), headers)
    try:
        with urllib.request.urlopen(req, timeout=3) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code


def main():
    fork.stop(STATE)
    shutil.rmtree(STATE, ignore_errors=True)
    settings = fork.start(MAX_AGE, FORK_PORT, STATE)
    s = read_json(settings)
    url, cfg = s["rpc"], s["pairs"][0]
    price_file, price_file_b = os.path.join(STATE, "price.json"), os.path.join(STATE, "price_b.json")
    cfg["sources"] = [{"id": "a", "type": "file", "path": price_file, "times_multiplier": True},
                      {"id": "b", "type": "file", "path": price_file_b, "times_multiplier": True}]
    s.update(source_max_age_s=5, poll_s=1, send_rpc="http://127.0.0.1:9")  # unreachable: every write takes the fallback
    write_json(settings, s)

    rpc = Rpc(url, timeout=60)  # the first reads of a fork fetch from the public RPC and can be slow
    hook = Hook(rpc, s["hook"], s["pool_manager"])
    token, quote = cfg["token"], s["quote_token"]
    c0, c1 = sorted((token, quote), key=lambda a: int(a, 16))
    decimals, multiplier = token_info(rpc, token, True)
    sqrt_base, _, shift = hook.feed(c0, c1)
    pair = Pair(token, quote, decimals, token_info(rpc, quote, False)[0], sqrt_base, shift)
    key = hook.key(c0, c1, cfg["tick_spacing"])
    me = fork.TEST_UPDATER
    word = lambda: hook.word(me)  # noqa: E731
    data = lambda: word() & (1 << DATA_BITS) - 1  # noqa: E731
    live = lambda: hook.live(c0, c1)  # noqa: E731
    status = lambda: read_json(os.path.join(STATE, "status.json")) or {"state": {}}  # noqa: E731
    events = lambda kind: [e for e in map(json.loads, open(os.path.join(STATE, "events.jsonl"))) if e["kind"] == kind]  # noqa: E731
    nonce = lambda: int(rpc.call("eth_getTransactionCount", [me, "latest"]), 16)  # noqa: E731

    # source price; fair = px * units of the underlying per token. Source b follows a, `b_off` apart, unless off.
    px = {"v": round(float(pair.k) / multiplier, 2), "on": True, "b_on": True, "b_off": 0}

    def feed_prices():
        while px["v"]:
            if px["on"]:
                write_json(price_file, {"px": px["v"]})
                if px["b_on"]:
                    write_json(price_file_b, {"px": px["v"] * (1 + px["b_off"])})
            time.sleep(0.5)

    def pair_mode():
        p = status()["pairs"][0]
        return p["mode"], p["mode_reason"] or "", p.get("half_bp") or 0

    def seller_gets():
        """What a seller of the token receives per token right now: pool price less the hook's fee."""
        return pair.price_at(hook.sqrt_price(key)) * (1 - hook.fee(key, pair.token_is_0) / 1e6)

    def at_cap(margin_bp, text):
        cap, got = px["v"] * multiplier * (1 - margin_bp / 1e4), seller_gets()
        check(cap * (1 - 0.3e-4) <= got <= cap, f"{text}: a seller gets {got:.4f}, cap {cap:.4f} ({(got / cap - 1) * 1e4:.2f} bp)")

    threading.Thread(target=feed_prices, daemon=True).start()
    command(STATE, "start")  # an old start command: must not start a bot that boots later
    time.sleep(1)
    env = dict(os.environ, EDDA_KEY=fork.TEST_KEY)
    procs = [subprocess.Popen([sys.executable, "-m", "bot.updater", settings], env=env),
             subprocess.Popen([sys.executable, "-m", "bot.agent", settings]),
             subprocess.Popen([sys.executable, "dashboard/serve.py", "--port", str(PORT), "--state", STATE,
                               "--operator-port", str(OPERATOR_PORT)])]
    try:
        print("start")
        n0 = nonce()
        check(wait(lambda: status().get("pairs") and status()["pairs"][0]["fair"], 15), "bot is up and has a price")
        time.sleep(3)
        check(status()["state"].get("name") == "stopped" and nonce() == n0 and not live(), "an old start command starts nothing")
        command(STATE, "start")
        check(wait(live, 10), "after a start command the quote is live on the hook")
        at_cap(s["margin_bp"], "normal margin")

        print("heartbeat")
        w0, gaps, end = word(), 0, time.time() + MAX_AGE + 6
        while time.time() < end:
            gaps += not live()
            time.sleep(0.5)
        w1 = word()
        check(gaps == 0, f"live for {MAX_AGE + 6} s without a gap (maxAge {MAX_AGE} s)")
        check(w1 >> DATA_BITS > w0 >> DATA_BITS and w1 & (1 << DATA_BITS) - 1 == w0 & (1 << DATA_BITS) - 1,
              "heartbeat rewrote the same quote with a new time")
        check(len(events("heartbeat")) >= 1 and events("heartbeat")[-1].get("gas_used"), "heartbeat is in the event log with its gas")

        print("price moves")
        d0, p0 = data(), px["v"]
        px["v"] = round(p0 * 1.0010, 4)
        time.sleep(4)
        check(data() == d0, "10 bp move: no new quote")
        px["v"] = round(p0 * 1.0040, 4)
        check(wait(lambda: data() != d0, 8), "40 bp move: new quote")
        time.sleep(1)
        at_cap(s["margin_bp"], "after the move")

        print("wide mode")
        d0 = data()
        command(STATE, "wide", by="check")
        check(wait(lambda: data() != d0, 8), "wide command: new quote")
        time.sleep(1)
        at_cap(s["wide_margin_bp"], "wide margin")
        command(STATE, "normal", by="check")
        check(wait(lambda: data() == d0, 8), "normal command: back to the normal quote")

        print("sources and windows")
        px["b_off"] = 0.005
        check(wait(lambda: pair_mode()[0] == "wide" and "apart" in pair_mode()[1] and pair_mode()[2] > 100, 10),
              "sources 50 bp apart: the pair quotes wide")
        px["b_off"] = 0
        check(wait(lambda: pair_mode()[0] == "normal" and pair_mode()[2] < 60, 10), "sources agree again: normal")
        px["b_on"] = False
        check(wait(lambda: pair_mode()[0] == "wide" and "only 1 of 2" in pair_mode()[1] and pair_mode()[2] > 100, 15),
              "one source silent: wide")
        px["b_on"] = True
        check(wait(lambda: pair_mode()[0] == "normal" and pair_mode()[2] < 60, 10), "both sources back: normal")
        add_window(STATE, "check window", time.time(), time.time() + 12, pair=cfg["name"], by="check")
        check(wait(lambda: pair_mode()[0] == "wide" and "check window" in pair_mode()[1] and pair_mode()[2] > 100, 10),
              "inside a wide window: wide")
        check(wait(lambda: pair_mode()[0] == "normal" and pair_mode()[2] < 60, 20), "after the window: normal")

        print("second writer")
        Sender(rpc, rpc, fork.TEST_KEY, s["chain_id"], hook.address, s["gas"]).write_word(data() + (1 << 14))
        check(wait(lambda: status()["state"].get("name") == "stopped", 10) and "someone else" in status()["state"]["reason"],
              "a foreign write to word 0 stops the bot")
        check(wait(lambda: any("someone else" in e["title"] for e in events("agent")), 8), "the agent noted the stop")
        n1 = nonce()
        time.sleep(4)
        check(nonce() == n1, "a stopped bot sends nothing")
        why = checks.verdict(STATE, time.time() + 61)
        check(why and "needs a person" in why, f"no restart without a person after a foreign write ({why})")

        print("dead source")
        command(STATE, "start")
        check(wait(lambda: status()["state"].get("name") == "quoting", 8), "start command after the stop: quoting again")
        px["on"] = False
        check(wait(lambda: status()["state"].get("name") == "stopped", 12) and "no fresh price" in status()["state"]["reason"],
              "price source silent: bot stops")
        command(STATE, "start")
        check(wait(lambda: events("refused"), 15) and status()["state"]["name"] == "stopped", "start without a price is refused")
        later = lambda: checks.verdict(STATE, time.time() + 61)  # noqa: E731
        check("prices are not back" in (later() or ""), "no restart while the source is silent")
        px["on"] = True
        check(wait(lambda: later() is None, 10), "restart allowed once prices are back (a minute after the stop)")
        write_json(os.path.join(STATE, "control.json"), dict(read_json(os.path.join(STATE, "control.json")), restart_limit=0))
        check("limit" in (later() or ""), "no restart over the daily limit")
        ok, why = checks.restart(STATE, "check asks", by="check")
        check(not ok and "less than a minute" in why and events("restart_refused"), f"restart right after the stop refused ({why})")
        command(STATE, "start")
        check(wait(lambda: status()["state"].get("name") == "quoting" and live(), 10), "with a price again: quoting and live")

        print("operator")
        half = status()["pairs"][0]["half_bp"]
        set_value(STATE, "margin_bp", s["margin_bp"] - 10, by="check")
        check(wait(lambda: status()["pairs"][0]["half_bp"] < half, 10), "a tighter margin is on chain within seconds")
        at_cap(s["margin_bp"] - 10, "tighter margin")

        print("stop")
        command(STATE, "stop")
        check(wait(lambda: status()["state"].get("name") == "stopped", 8), "stop command stops the bot")
        check(wait(lambda: status()["pairs"][0]["quote"] == "pulled", 10), "the stop command pulls the quote in one write")
        check(hook.fee(key, pair.token_is_0) == 100_000, "pulled: a sale into the pool pays the hook's fee cap")
        check(wait(lambda: not live(), MAX_AGE + 8), "the quote goes stale after maxAge")
        fee, stale_fee = hook.fee(key, pair.token_is_0), hook.params()["stale_fee"]
        check(fee == stale_fee, f"stale: the hook charges staleFee ({fee / 1e4:.0f} %)")

        print("page")
        st = status()
        need = {"v", "t", "chain_id", "hook", "updater", "state", "operator_mode", "windows", "margin_bp", "max_age_s", "word",
                "pairs", "last_tx", "day"}
        check(need <= set(st) and {"fair", "refs", "mode", "bid", "ask", "sources", "pool_price", "fee_sell", "index", "pool_id"}
              <= set(st["pairs"][0]), "status file has the agreed fields")
        series = json.loads(http("/series.json")[1])
        modes = {x["mode"] for x in series}
        check(len(series) > 20 and {"normal", "wide", "stale"} <= modes and set(series[-1]["refs"]) == {"a", "b"},
              f"chart samples served ({len(series)}, modes {sorted(modes)})")
        check(events("update")[-1].get("block") and not any("getLogs" in e["text"] for e in events("error")),
              "writes carry their block, the swap reader ran without errors")
        served = http("/status.json")[1].decode() + http("/events.json")[1].decode()
        check(not any(x in served for x in (url, STATE, fork.TEST_KEY[2:])), "status and events have no RPC address, path or key")
        check(st["label"] == "local fork", "status is marked as a local fork")
        check(http("/")[0] == 200 and http("/status.json")[0] == 200 and isinstance(json.loads(http("/events.json")[1]), list),
              "server delivers page, status and events")
        check(b"js/main.js" in http("/")[1] and http("/js/sources/bot.js")[0] == 200 and http("/css/edda.css")[0] == 200,
              "server delivers the dashboard and its files")
        check(json.loads(http(f"/events.json?since={time.time() + 60}")[1]) == [] and json.loads(http(f"/series.json?since={time.time() + 60}")[1]) == [],
              "?since= returns only newer lines")
        check(all(http(p)[0] == 404 for p in ("/control.json", "/settings.json", "/../bot/settings.example.json", "/state/check/control.json",
                                              "/serve.py", "/js/../serve.py", "/js/../../bot/settings.example.json")),
              "server delivers nothing else")
        action = {"name": "setSpread", "args": {"normalBps": 120}}
        check(post(PORT, action) == 403 and post(OPERATOR_PORT, action, header=False) == 403,
              "operator actions refused on the public port and without the page's header")
        check(post(OPERATOR_PORT, action) == 200 and read_json(os.path.join(STATE, "control.json"))["margin_bp"] == 60
              and events("setting"), "the operator port sets the spread (120 bps = 60 bp margin)")
        check(post(OPERATOR_PORT, {"name": "setSpread", "args": {"normalBps": 20}}) == 400, "a spread outside the range is refused")
        if shutil.which("node"):  # run the page's own script once and look at what it rendered
            out = json.loads(subprocess.run(["node", "dev/render.js", f"http://127.0.0.1:{PORT}/plain.html"], capture_output=True, text=True).stdout or "{}")
            p = st["pairs"][0]
            check("stopped" in out.get("state", "") and "local fork" in out["state"] and f"{p['fair']:.2f}" in out.get("pairs", "")
                  and st["word"]["hex"] in out.get("word", "") and "update" in out.get("events", ""),
                  "the page renders state, quote, word and events")
        day = st["day"]
        print(f"  {day['updates']} updates, {day['heartbeats']} heartbeats, gas {day['gas_used']}, "
              f"{day['gas_used'] // max(1, day['updates'] + day['heartbeats'])} per write (fork: without the L1 data share)")
    finally:
        px["v"] = 0
        for p in procs:
            p.terminate()
        fork.stop(STATE)
    print(f"\n{'FAILED: ' + str(len(failed)) if failed else 'all checks passed'}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
