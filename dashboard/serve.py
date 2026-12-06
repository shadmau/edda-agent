"""Serves the dashboard and the bot's status files. Public port is read-only.

usage: python dashboard/serve.py [--bind 127.0.0.1] [--port 8794] [--state state] [--operator-port 8795]

  /                 the dashboard (index.html with css/, js/, assets/)
  /plain.html       a plain page with every field, for checking
  /status.json      the bot's status
  /events.json      the last events; ?since=<unix time> for newer ones only
  /series.json      chart samples of the last two hours; ?since=<unix time> likewise
  /feeds.json       when the agent's outside sources were last read
  /config.json      the public RPC the plain page reads the hook from (--rpc), and whether this is the operator port
  POST /act         operator actions, only on --operator-port (127.0.0.1 only, use an SSH tunnel)"""
import argparse
import http.server
import json
import os
import re
import sys
import threading
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from bot.control import command, set_value  # noqa: E402
from bot.files import tail  # noqa: E402

STATIC = re.compile(r"^/(index\.html|plain\.html|css/[\w.-]+\.css|js/(?:[\w-]+/)?[\w.-]+\.js|assets/[\w.-]+\.svg)$")
TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".svg": "image/svg+xml"}
SERIES_LINES = 1440  # per pair: two hours at one sample every 5 s


def newer(items, since):
    return [x for x in items if x.get("t", 0) > since] if since else items


def act(state, name, args):
    """Operator action from the page. Page shows spread, bot margin = spread / 2."""
    if name == "setSpread":
        key, bps = ("margin_bp", args["normalBps"]) if "normalBps" in args else ("wide_margin_bp", args["wideBps"])
        set_value(state, key, float(bps) / 2, by="operator")
    elif name == "setPaused":
        command(state, "stop" if args["paused"] else "start", by="operator")
    elif name == "setRestartLimit":
        set_value(state, "restart_limit", int(args["limit"]), by="operator")
    elif name not in ("signIn", "signOut"):
        raise ValueError(f"unknown action {name}")


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        state = self.server.args.state
        url = urlparse(self.path)
        path = "/index.html" if url.path == "/" else url.path
        try:
            since = float(parse_qs(url.query).get("since", ["0"])[0])
        except ValueError:
            since = 0
        if STATIC.match(path) and ".." not in path:
            try:
                with open(os.path.join(HERE, path[1:]), "rb") as f:
                    return self.reply(f.read(), TYPES[os.path.splitext(path)[1]])
            except OSError:
                return self.send_error(404)
        if path in ("/status.json", "/feeds.json"):
            try:
                with open(os.path.join(state, "status.json" if path == "/status.json" else "feeds_status.json"), "rb") as f:
                    return self.reply(f.read())
            except OSError:
                return self.reply(b"null")
        if path == "/config.json":
            return self.reply(json.dumps({"rpc": self.server.args.rpc, "operator": self.server.operator}).encode())
        if path == "/events.json":
            return self.reply(json.dumps(newer(tail(os.path.join(state, "events.jsonl"), 300), since)).encode())
        if path == "/series.json":
            lines = SERIES_LINES * self.server.pairs
            return self.reply(json.dumps(newer(tail(os.path.join(state, "series.jsonl"), lines), since)).encode())
        self.send_error(404)

    def do_POST(self):
        # custom header forces a CORS preflight from other sites, which we never allow
        if not self.server.operator or self.path != "/act" or self.headers.get("x-edda") != "1":
            return self.reply(json.dumps({"error": "Only the operator can change settings."}).encode(), code=403)
        try:
            body = json.loads(self.rfile.read(min(int(self.headers.get("content-length", 0)), 10_000)))
            act(self.server.args.state, body.get("name"), body.get("args") or {})
        except (ValueError, TypeError, KeyError) as e:
            return self.reply(json.dumps({"error": str(e) or "bad request"}).encode(), code=400)
        return self.reply(b'{"ok": true}')

    def reply(self, body, kind="application/json", code=200):
        self.send_response(code)
        self.send_header("content-type", kind)
        self.send_header("cache-control", "no-store")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--bind", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8794)
    ap.add_argument("--state", default="state")
    ap.add_argument("--pairs", type=int, default=2, help="pairs the bot quotes, sizes the chart history")
    ap.add_argument("--rpc", default="", help="a public RPC for the plain page")
    ap.add_argument("--operator-port", type=int, help="also serve on 127.0.0.1 at this port, with operator actions")
    a = ap.parse_args()
    servers = [((a.bind, a.port), False)] + ([(("127.0.0.1", a.operator_port), True)] if a.operator_port else [])
    for i, (where, operator) in enumerate(servers):
        server = http.server.ThreadingHTTPServer(where, Handler)
        server.args, server.pairs, server.operator = a, a.pairs, operator
        if i == len(servers) - 1:
            server.serve_forever()
        threading.Thread(target=server.serve_forever, daemon=True).start()
