#!/bin/sh
# Runs bot, agent, feeds and page server until Ctrl-C. Each process is restarted 10 s after it exits,
# gives up after 20 quick exits in a row (< 10 min runtime). Logs in <state>/logs/.
# A restarted bot stays stopped until a start command (agent asks, bot/checks.py decides).
#
# usage: EDDA_KEY=... [EDDA_LLM_KEY=... FINNHUB_KEY=... UNISWAP_API_KEY=...] ./run.sh [settings.json] [page server options, e.g. --bind 0.0.0.0 --port 8794 --pairs 1]
set -u
cd "$(dirname "$0")"
settings=${1:-bot/settings.json}
[ $# -gt 0 ] && shift
py=${PYTHON:-.venv/bin/python}
state=$($py -c 'import json, sys; print(json.load(open(sys.argv[1])).get("state", "state"))' "$settings") || exit 1
mkdir -p "$state/logs"

keep() {  # name, command...
    name=$1; shift
    n=0
    while [ $n -lt 20 ]; do
        started=$(date +%s)
        "$@" >> "$state/logs/$name.log" 2>&1
        code=$?
        [ $(($(date +%s) - started)) -ge 600 ] && n=0
        n=$((n + 1))
        echo "$(date -u +%FT%TZ) $name ended with code $code ($n of 20 quick ends)" | tee -a "$state/logs/$name.log"
        sleep 10
    done
}

trap 'trap - INT TERM; kill 0' INT TERM
keep agent $py -m bot.agent "$settings" &
sleep 3  # agent only reads new events, so start it before the bot
keep bot $py -m bot.updater "$settings" &
keep feeds $py -m bot.feeds "$settings" &
[ -n "${UNISWAP_API_KEY:-}" ] && keep uniswap $py -m bot.uniswap "$settings" &
keep page $py dashboard/serve.py --state "$state" "$@" &
echo "running: bot, agent, feeds, page (logs in $state/logs). Ctrl-C stops all."
wait
