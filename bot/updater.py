"""Quoting bot for the edda hook. Word 0 of the updater's bank holds all pairs and doubles as heartbeat.

Only quotes after a start command newer than the process and the last stop (bot/control.py).
If a rule trips it stops: no more writes, the quote goes stale after maxAge and the hook charges staleFee.
Never touches liquidity.

Wide mode per pair: operator command, wide window (control.json), sources more than agree_bp apart,
or fewer than min_sources fresh. No fresh source at all -> stop.

usage: EDDA_KEY=0x... python -m bot.updater [settings.json]"""
import json
import os
import statistics
import sys
import time
from fractions import Fraction

from .chain import Hook, Rpc, Sender, swaps, token_info
from .files import add_event, append_line, read_json, write_json
from .quote import DATA_BITS, MAX_HALF, Pair, build_word, field_of
from .sources import SOURCES

DATA_MASK = (1 << DATA_BITS) - 1
SLOW_S = 15  # params, fees and pool price are read this often


PULL_FIELDS = (MAX_HALF << 14 | 1, MAX_HALF << 14 | 0x3FFF)  # lowest possible bids, used for the operator pause


class Stop(Exception):
    pass


class Market:
    """A pair from the settings plus its live state."""

    def __init__(self, cfg):
        self.cfg, self.name = cfg, cfg["name"]
        self.prices = {}    # source id -> (price as the source gives it, time)
        self.refs = {}      # source id -> fresh price per token
        self.fair = None    # median of the fresh prices per token
        self.field = None   # our field on chain
        self.quoted = None  # (fair, margin) that field was built from
        self.mode, self.why = "normal", None
        self.qty, self.cash = 0.0, 0.0  # today's fills: tokens and quote currency, + = the liquidity received
        self.multiplier, self.pool_price, self.fee_sell, self.fee_buy, self.live = 1.0, None, None, None, False


class Bot:
    def __init__(self, s):
        self.s, self.dir = s, s.get("state", "state")
        os.makedirs(self.dir, exist_ok=True)
        self.rpc = Rpc(s["rpc"])
        self.hook = Hook(self.rpc, s["hook"], s["pool_manager"])
        self.sender = Sender(self.rpc, Rpc(s.get("send_rpc") or s["rpc"]), os.environ["EDDA_KEY"], s["chain_id"],
                             self.hook.address, s["gas"])
        self.me = self.sender.address
        self.markets = [Market(cfg) for cfg in s["pairs"]]
        now = time.time()
        self.state, self.reason, self.since, self.stop_t = "stopped", "waiting for a start command", now, now
        self.control, self.max_age, self.updater, self.stale_fee = {}, None, None, None
        self.seen = None     # word 0 as last read from the chain
        self.sent = {}       # data bits -> our recent writes
        self.pending = None  # data bits of a write not yet seen on chain
        self.errors, self.last_error, self.last_tx, self.slow_t, self.alarm = 0, None, None, 0, False
        self.chain_t = None  # time of the newest block, read while stopped so a restart can wait for the chain
        self.control, self.pulled = {}, None  # last read control.json; word of the last pause pull
        self.day, self.sample_t, self.fill_block = {}, 0, None

    def event(self, kind, **fields):
        add_event(self.dir, kind, **fields)

    def load(self):
        """Feeds, decimals, pool keys. Reloaded on every start since a rebase changes the index meaning."""
        quote = self.s["quote_token"]
        quote_decimals = token_info(self.rpc, quote, False)[0]
        for m in self.markets:
            token = m.cfg["token"]
            c0, c1 = sorted((token, quote), key=lambda a: int(a, 16))
            sqrt_base, word, shift = self.hook.feed(c0, c1)
            if not sqrt_base or word != 0:
                raise Stop(f"{m.name}: no feed in word 0 of this hook")
            decimals, m.multiplier = token_info(self.rpc, token, m.cfg.get("ui_multiplier"))
            m.pair = Pair(token, quote, decimals, quote_decimals, sqrt_base, shift)
            m.key = self.hook.key(c0, c1, m.cfg["tick_spacing"])

    def read_prices(self, now):
        for m in self.markets:
            for src in m.cfg["sources"]:
                try:
                    m.prices[src["id"]] = SOURCES[src["type"]](src)
                except Exception:
                    pass  # the old price stays until it is too old
            m.refs = {src["id"]: m.prices[src["id"]][0] * (m.multiplier if src.get("times_multiplier") else 1)
                      for src in m.cfg["sources"]
                      if src["id"] in m.prices and now - m.prices[src["id"]][1] <= self.s["source_max_age_s"]}
            m.fair = statistics.median(m.refs.values()) if m.refs else None

    def set_modes(self, now):
        """Normal or wide per pair, with the reason."""
        for m in self.markets:
            window = next((w for w in self.control.get("windows", []) if w["from"] <= now < w["to"]
                           and w.get("pair") in (None, m.name)), None)
            gap = (max(m.refs.values()) - min(m.refs.values())) / m.fair * 1e4 if m.refs else 0  # highest to lowest
            if self.control.get("mode") == "wide":
                why = f"wide by {self.control.get('mode_by')}"
            elif window:
                why = f"window: {window['title']}"
            elif m.refs and len(m.refs) < self.s["min_sources"]:
                why = f"only {len(m.refs)} of {len(m.cfg['sources'])} sources fresh"
            elif gap > self.s["agree_bp"]:
                why = f"sources {gap:.0f} bp apart"
            else:
                why = None
            mode = "wide" if why else "normal"
            if mode != m.mode or (why or "").split(" ")[0] != (m.why or "").split(" ")[0]:
                self.event("mode", pair=m.name, mode=mode, reason=why)
            m.mode, m.why = mode, why

    def read_slow(self, now):
        if now - self.slow_t < SLOW_S or not hasattr(self.markets[0], "pair"):
            return
        self.slow_t = now
        self.read_fills()
        params = self.hook.params()
        self.max_age, self.updater, self.stale_fee = params["max_age"], params["updater"], params["stale_fee"]
        for m in self.markets:
            m.multiplier = token_info(self.rpc, m.cfg["token"], m.cfg.get("ui_multiplier"))[1]
            m.pool_price = m.pair.price_at(self.hook.sqrt_price(m.key))
            m.fee_sell = self.hook.fee(m.key, m.pair.token_is_0)       # a taker sells the token
            m.fee_buy = self.hook.fee(m.key, not m.pair.token_is_0)
            m.live = self.hook.live(m.key[0], m.key[1])
        if self.state == "quoting":
            # a stale quote shows staleFee, not the distance to the liquidity
            high = any(m.live and m.fee_sell >= self.s["fee_alarm"] for m in self.markets)
            if high and not self.alarm:
                self.event("alarm", text="sell fee close to the cap: the bid is far below the parked liquidity")
            self.alarm = high

    def read_fills(self):
        """New swaps on our pools. Failed ranges are retried next time."""
        head = int(self.rpc.call("eth_blockNumber"), 16)
        if self.fill_block is None:
            self.fill_block = head
        for m in self.markets:
            for x in swaps(self.rpc, self.hook.pool_manager, self.hook.pool_id(m.key), self.fill_block + 1, head):
                side, qty, price = m.pair.fill(x["amount0"], x["amount1"])
                self.event("fill", pair=m.name, side=side, qty=qty, price=price, fee=x["fee"], tx=x["tx"], block=x["block"])
                self.book(m, side, qty, price)
        self.fill_block = head

    def book(self, m, side, qty, price):
        sign = 1 if side == "buy" else -1
        m.qty, m.cash = m.qty + sign * qty, m.cash - sign * qty * price

    def load_book(self):
        """Rebuild today's fills, writes and gas from the event log, so restarts keep the daily numbers."""
        counts = self.today()
        by_name = {m.name: m for m in self.markets}
        try:
            with open(os.path.join(self.dir, "events.jsonl")) as f:
                for line in f:
                    if not any(k in line for k in ('"fill"', '"update"', '"heartbeat"')):
                        continue
                    e = json.loads(line)
                    if time.strftime("%Y-%m-%d", time.gmtime(e["t"])) != counts["date"]:
                        continue
                    if e["kind"] == "fill" and e["pair"] in by_name:
                        self.book(by_name[e["pair"]], e["side"], e["qty"], e["price"])
                    elif e["kind"] in ("update", "heartbeat"):
                        counts[e["kind"] + "s"] += 1
                        counts["gas_used"] += e.get("gas_used", 0)
                        counts["fee_eth"] += e.get("fee_eth", 0)
        except OSError:
            pass

    def step(self, now):
        self.control = read_json(os.path.join(self.dir, "control.json"), {})
        self.read_prices(now)
        self.set_modes(now)
        self.track(self.hook.word(self.me), now)
        if self.state == "stopped":
            self.chain_t = int(self.rpc.call("eth_getBlockByNumber", ["latest", False])["timestamp"], 16)
            if self.control.get("run") and self.control.get("run_t", 0) > self.stop_t:
                self.start(now, self.control.get("run_by"))
        elif not self.control.get("run"):
            raise Stop("stop command")
        self.read_slow(now)
        if self.state == "quoting":
            self.check()
            self.write(now)

    def start(self, now, by):
        self.load()
        self.slow_t = 0
        self.read_slow(now)
        if self.updater.lower() != self.me.lower():
            raise Stop("this key is not the hook's updater")
        for m in self.markets:
            m.field = m.quoted = None
        self.alarm = False
        self.check()
        self.state, self.reason, self.since = "quoting", None, now
        self.event("start", by=by)

    def margin(self, m):
        return Fraction(str(self.setting("wide_margin_bp" if m.mode == "wide" else "margin_bp"))) / 10_000

    def setting(self, key):
        """Operator value from control.json if set, else from settings."""
        return self.control.get(key, self.s[key])

    def threshold(self, m):
        """Max fair move (bp) before a new write. At most half the margin so a tight bid never reaches fair."""
        return min(self.s["threshold_bp"], float(self.margin(m)) * 5_000)

    def check(self):
        """Rules that stop the bot."""
        if self.updater.lower() != self.me.lower():
            raise Stop("this key is no longer the hook's updater")
        for m in self.markets:
            if m.fair is None:
                raise Stop(f"{m.name}: no fresh price")
            field = m.pair.field(m.fair, self.margin(m))
            if field is None or abs((field & 0x3FFF) - 8192) > self.s["edge_index"]:
                raise Stop(f"{m.name}: price too far from the base price of the feed")
        if self.today()["fee_eth"] > self.s["gas"]["max_eth_per_day"]:
            raise Stop("gas budget of the day is used up")

    def track(self, word, now):
        """Tracks word 0 on chain: confirms our writes, stops on a foreign write while quoting."""
        if self.seen is not None and word >> DATA_BITS < self.seen >> DATA_BITS:
            return  # answer of a read node that trails behind
        if word == self.seen:
            if self.pending is not None and now - self.sent[self.pending]["t"] > self.s["tx_timeout_s"]:
                self.pending = None
                raise RuntimeError("write not seen on chain")
            return
        self.seen, data = word, word & DATA_MASK
        sent = self.sent.get(data)
        if not sent or now - sent["t"] > 120:
            if self.state == "quoting":
                raise Stop("word 0 was written by someone else")
            return
        if data == self.pending:
            self.pending = None
        for m, field, quoted in zip(self.markets, sent["fields"], sent["quoted"]):
            m.field, m.quoted = field, quoted
        receipt = self.sender.receipt(sent["hash"]) or {}
        day = self.today()
        day[sent["kind"] + "s"] += 1
        day["gas_used"] += receipt.get("gas_used", 0)
        day["fee_eth"] += receipt.get("fee_eth", 0)
        self.last_tx = {"hash": sent["hash"], "kind": sent["kind"], "t": word >> DATA_BITS, "block": receipt.get("block"),
                        "gas_used": receipt.get("gas_used"), "fee_eth": receipt.get("fee_eth")}
        self.event(sent["kind"], word=hex(data), block_t=self.last_tx["t"], **({"pulled": True} if sent.get("pulled") else {}),
                   **{k: v for k, v in self.last_tx.items() if k not in ("kind", "t")})

    def write(self, now):
        """Writes word 0 if price moved past the threshold, margin changed or heartbeat is due."""
        if self.pending is not None:
            return
        moved = any(m.quoted is None or m.quoted[1] != self.margin(m)
                    or abs(m.fair / m.quoted[0] - 1) * 1e4 > self.threshold(m) for m in self.markets)
        if not moved and now - (self.seen >> DATA_BITS) < self.s["beat"] * self.max_age:
            return
        if moved:
            fields = [m.pair.field(m.fair, self.margin(m)) for m in self.markets]
            quoted = [(m.fair, self.margin(m)) for m in self.markets]
            for m, field in zip(self.markets, fields):  # decode what will go on chain and compare with the cap
                bid, ask, margin = *m.pair.quote(field), self.margin(m)
                if bid > Fraction(m.fair) * (1 - margin) or ask < Fraction(m.fair) * (1 + margin):
                    raise Stop(f"{m.name}: quote inside the margin, not sent")
        else:
            fields, quoted = [m.field for m in self.markets], [m.quoted for m in self.markets]
        data = build_word([m.pair for m in self.markets], fields)
        try:
            tx = self.sender.write_word(data)
        except RuntimeError as e:
            # the node already holds this very transaction from an earlier try: keep waiting for it
            if data not in self.sent or not any(x in str(e).lower() for x in ("already", "nonce too low")):
                raise
            tx = self.sent[data]["hash"]
        self.sent[data] = {"hash": tx, "kind": "update" if moved else "heartbeat", "t": now, "fields": fields, "quoted": quoted}
        self.pending = data
        for old in list(self.sent)[:-4]:
            del self.sent[old]

    def today(self):
        date = time.strftime("%Y-%m-%d", time.gmtime())
        if self.day.get("date") != date:
            if self.day:
                for m in self.markets:
                    m.qty = m.cash = 0.0
            self.day = {"date": date, "updates": 0, "heartbeats": 0, "gas_used": 0, "fee_eth": 0.0}
        return self.day

    def stop(self, reason, now):
        quoting = self.state == "quoting"
        self.event("stop" if quoting else "refused", reason=reason)
        self.state, self.reason, self.since, self.stop_t, self.pending = "stopped", reason, now, now, None
        if quoting and reason == "stop command":
            self.pull(now)

    def pull(self, now):
        """Operator pause: one write that sets every bid as low as possible, so swaps pay the fee cap right away
        instead of after maxAge. Meant for bid-only pools (their ask is just the pool price)."""
        try:
            fields = [min(PULL_FIELDS, key=lambda f: m.pair.quote(f)[0]) for m in self.markets]
            data = build_word([m.pair for m in self.markets], fields)
            tx = self.sender.write_word(data)
        except Exception as e:
            self.event("error", text=f"quote not pulled: {type(e).__name__}: {e}"[:200])
            return
        self.sent[data] = {"hash": tx, "kind": "update", "t": now, "fields": fields, "quoted": [None] * len(fields), "pulled": True}
        self.pending = self.pulled = data

    def quote_now(self, m, now):
        """(bid, ask, mode) as the hook sees it now: no bid and ask while stale or before the first word."""
        if not hasattr(m, "pair") or self.seen is None:
            return None, None, "off"
        f = field_of(self.seen, m.pair.shift)
        if self.seen & DATA_MASK == self.pulled or f in PULL_FIELDS:  # also after a restart, when self.pulled is gone
            return None, None, "pulled"
        bid, ask = (float(x) for x in m.pair.quote(f))
        if self.max_age is None or now - (self.seen >> DATA_BITS) > self.max_age:
            return None, None, "stale"
        return bid, ask, m.mode if self.state == "quoting" else "stopped"

    def sample(self, now):
        """One line per pair for the chart, every `sample_s` seconds."""
        if now - self.sample_t < self.s["sample_s"]:
            return
        self.sample_t = now
        uni = read_json(os.path.join(self.dir, "uniswap.json")) or {}  # bot/uniswap.py, for the chart only
        uni = uni.get("pairs", {}) if now - uni.get("t", 0) < 30 else {}
        for m in self.markets:
            bid, ask, mode = self.quote_now(m, now)
            append_line(os.path.join(self.dir, "series.jsonl"), {"t": round(now, 1), "pair": m.name, "bid": bid, "ask": ask,
                        "fair": m.fair, "refs": m.refs, "uniswap": uni.get(m.name), "mode": mode})

    def status(self, now):
        pairs = []
        for m in self.markets:
            bid, ask, quote_mode = self.quote_now(m, now)
            p = {"name": m.name, "token": m.cfg["token"], "multiplier": m.multiplier, "fair": m.fair, "refs": m.refs,
                 "mode": m.mode, "mode_reason": m.why, "margin_bp": float(self.margin(m) * 10_000), "quote": quote_mode,
                 "bid": bid, "ask": ask, "pool_price": m.pool_price, "fee_sell": m.fee_sell, "fee_buy": m.fee_buy,
                 "book": {"qty": m.qty, "cash": m.cash, "pnl": m.cash + m.qty * m.fair if m.fair else None},
                 "sources": [{"id": src["id"], "type": src["type"], "market": src.get("market") or src.get("market_id"),
                              "px": m.prices[src["id"]][0], "age_s": round(now - m.prices[src["id"]][1], 1)}
                             for src in m.cfg["sources"] if src["id"] in m.prices]}
            if hasattr(m, "pair") and self.seen is not None:  # the field as it stands on chain
                field = field_of(self.seen, m.pair.shift)
                p.update(pool_id="0x" + self.hook.pool_id(m.key).hex(), index=field & 0x3FFF,
                         half_bp=(field >> 14) / 10, shift=m.pair.shift, base=float(m.pair.k))
            pairs.append(p)
        return {"v": 2, "t": round(now, 1), "label": self.s.get("label"), "chain_id": self.s["chain_id"], "hook": self.hook.address,
                "pool_manager": self.hook.pool_manager, "updater": self.me, "quote_token": self.s["quote_token"],
                "state": {"name": self.state, "reason": self.reason, "since": round(self.since, 1)},
                "operator_mode": self.control.get("mode", "normal"), "windows": self.control.get("windows", []),
                "margin_bp": self.setting("margin_bp"), "wide_margin_bp": self.setting("wide_margin_bp"), "threshold_bp": self.s["threshold_bp"],
                "restart_limit": self.control.get("restart_limit", 5),
                "max_age_s": self.max_age, "stale_fee": self.stale_fee, "chain_block_t": self.chain_t,
                "word": None if self.seen is None else {"index": 0, "hex": f"0x{self.seen:064x}", "written": self.seen >> DATA_BITS},
                "pairs": pairs, "last_tx": self.last_tx, "day": self.today()}

    def run(self):
        self.load_book()
        self.event("boot", updater=self.me)
        if read_json(os.path.join(self.dir, "control.json"), {}).get("run"):
            # was running and nobody stopped it -> crash or reboot
            self.reason = "process restarted"
            self.event("stop", reason=self.reason)
        try:
            self.load()
        except Exception:
            pass  # only for the status file; a start loads again
        while True:
            now = time.time()
            try:
                self.step(now)
                self.errors, self.last_error = 0, None
            except Stop as e:
                self.stop(str(e), now)
            except Exception as e:
                self.errors += 1
                text = f"{type(e).__name__}: {e}"[:200]
                if text != self.last_error:
                    self.event("error", text=text)
                self.last_error = text
                if self.state == "quoting" and self.errors >= self.s["max_errors"]:
                    self.stop(f"{self.errors} errors in a row, last: {text}", now)
            try:
                self.sample(now)
            except Exception:
                pass
            write_json(os.path.join(self.dir, "status.json"), self.status(now))
            time.sleep(max(0.2, self.s["poll_s"] - (time.time() - now)))


if __name__ == "__main__":
    Bot(read_json(sys.argv[1] if len(sys.argv) > 1 else "bot/settings.json")).run()
