"""Uniswap reference price for the chart: buy and sell `usd` dollars of the token over the best route
(Uniswap API, POST /v1/quote). Not part of the fair price.

Two quotes per pair every every_s (default 2 s ~ 1 req/s, the API allows 6 per key). RPC only for the decimals
at start. On errors: backoff up to 60 s, log only new error texts. Writes uniswap.json, the bot adds it to
the chart samples if fresh.

usage: UNISWAP_API_KEY=... python -m bot.uniswap [settings.json]"""
import json
import os
import sys
import time
import urllib.request

from .chain import Rpc
from .files import read_json, write_json

URL = "https://trade-api.gateway.uniswap.org/v1/quote"
SWAPPER = "0x000000000000000000000000000000000000dEaD"  # the API wants a sender; nothing is ever sent


def quote(key, chain_id, token_in, token_out, amount):
    """Raw amount of token_out for `amount` raw units of token_in."""
    body = dict(type="EXACT_INPUT", amount=str(amount), tokenInChainId=chain_id, tokenOutChainId=chain_id,
                tokenIn=token_in, tokenOut=token_out, swapper=SWAPPER, routingPreference="BEST_PRICE",
                protocols=["V2", "V3", "V4"], hooksOptions="V4_HOOKS_INCLUSIVE")
    req = urllib.request.Request(URL, json.dumps(body).encode(), {
        "content-type": "application/json", "accept": "application/json", "x-api-key": key, "user-agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=5) as r:
        return int(json.load(r)["quote"]["output"]["amount"])


def prices(key, chain_id, usd_token, usd_dec, pairs, usd):
    """{pair: {"buy": dollars per token paying `usd`, "sell": dollars per token selling `usd` worth}}"""
    out = {}
    for name, token, dec in pairs:
        got = quote(key, chain_id, usd_token, token, int(usd * 10 ** usd_dec)) / 10 ** dec
        buy = usd / got
        amount = int(usd / buy * 10 ** dec)
        sell = quote(key, chain_id, token, usd_token, amount) / 10 ** usd_dec / (amount / 10 ** dec)
        out[name] = {"buy": round(buy, 4), "sell": round(sell, 4)}
    return out


def main():
    s = read_json(sys.argv[1] if len(sys.argv) > 1 else "bot/settings.json")
    cfg = s.get("uniswap", {})
    key = os.environ.get(cfg.get("api_key_env", "UNISWAP_API_KEY"))
    if not key:
        sys.exit("uniswap: no API key in the environment")
    rpc = Rpc(s["rpc"])
    decimals = lambda token: rpc.read(token, "decimals()", out=("uint8",))[0]  # noqa: E731
    usd_dec = decimals(s["quote_token"])
    pairs = [(p["name"], p["token"], decimals(p["token"])) for p in s["pairs"]]
    path = os.path.join(s.get("state", "state"), "uniswap.json")
    usd, every = cfg.get("usd", 100), cfg.get("every_s", 2)
    wait, last_error = 0, None
    print(time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime()), f"uniswap: {len(pairs)} pairs, {usd} $, every {every} s", flush=True)
    while True:
        time.sleep(wait)
        try:
            write_json(path, {"t": time.time(), "usd": usd, "pairs": prices(key, s["chain_id"], s["quote_token"], usd_dec, pairs, usd)})
            wait, last_error = every, None
        except Exception as e:
            text = f"{type(e).__name__}: {e}"[:200]
            if text != last_error:
                print(time.strftime("%H:%M:%S"), "uniswap:", text, flush=True)
            wait, last_error = min(60, max(every, wait) * 2), text


if __name__ == "__main__":
    main()
