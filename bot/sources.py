"""Price sources. Each returns (price, timestamp) or raises.

With "times_multiplier" the price is per share and gets multiplied by the token's multiplier,
otherwise it's already per token."""
import json
import os
import time

from .chain import get, post


def mid(bid, ask, cfg):
    """Book mid. Rejects books wider than max_spread_bp."""
    m = (bid + ask) / 2
    if not 0 <= (ask - bid) / m * 1e4 <= cfg.get("max_spread_bp", 30):
        raise ValueError("book too wide")
    return m


def hyperliquid(cfg):
    book = post("https://api.hyperliquid.xyz/info", {"type": "l2Book", "coin": cfg["market"]})
    bid, ask = (float(side[0]["px"]) for side in book["levels"])
    return mid(bid, ask, cfg), book["time"] / 1000


def lighter(cfg):
    """Lighter (Robinhood Chain instance). No timestamp in the response, so we use receive time."""
    book = get(f"https://api.rh.lighter.xyz/api/v1/orderBookOrders?market_id={cfg['market_id']}&limit=1")
    return mid(float(book["bids"][0]["price"]), float(book["asks"][0]["price"]), cfg), time.time()


def file(cfg):
    """Test source: {"px": 123.4} in a file."""
    with open(cfg["path"]) as f:
        return float(json.load(f)["px"]), os.path.getmtime(cfg["path"])


SOURCES = {"hyperliquid": hyperliquid, "lighter": lighter, "file": file}
