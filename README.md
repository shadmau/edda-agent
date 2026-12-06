# edda-agent

A small quoting bot with an AI risk agent for [edda](https://github.com/shadmau/edda), a Uniswap v4 hook that
quotes tokenized stocks on Robinhood Chain. The liquidity stays parked in the pool; the hook sets the price of
every swap through its fee, from a quote the bot writes into a single storage word. One write of 33 bytes
refreshes the quotes of all pools.

## How it works

| Part | File | What it does |
|---|---|---|
| Bot | `bot/updater.py` | Reads prices (Hyperliquid, Lighter), takes the median as fair price, writes bid and ask into the hook's word when the quote moves past a threshold, and a heartbeat before the quote goes stale |
| Agent | `bot/agent.py` | Reads the bot's events and a folder of messages, asks a language model, and can do two things only: set a window in which a pair quotes wide, and ask for a restart after a stop |
| Feeds | `bot/feeds.py` | Puts what is new from Finnhub (MSFT news, earnings dates) and the Lighter and Hyperliquid status pages into the agent's message folder |
| Checks | `bot/checks.py` | Decides whether a restart is allowed: only after a stop that clears by itself, a minute later at the earliest, with fresh prices, at most 5 times a day |
| Control | `bot/control.py` | Operator commands: start, stop, wide, normal, window |
| Page | `dashboard/` | Live view of quote, chart, price sources, agent decisions, fills and gas; read-only |

The live MSFT/USDG pool holds its liquidity in USDG, so it buys MSFT; its ask on the page is the hook's price.

Safety rules in the bot:

- Margin goes into the spread, the mid stays at the fair price. Every word is decoded before it is sent and
  refused if the bid would be closer to fair than the margin allows.
- Quotes wide when sources disagree by more than `agree_bp`, when fewer than `min_sources` are fresh, inside an
  agent or operator window, or on the operator's command. Stops without any fresh price, on a write by another
  wallet, after repeated errors, or when the day's gas budget is spent.
- A stopped bot sends nothing: the quote expires after the hook's `maxAge`, and swaps then pay the hook's stale fee.
- The bot's key can only write quotes. Its wallet holds only gas and cannot move liquidity.

## Run

Needs Python 3.12 or newer.

```sh
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp bot/settings.example.json bot/settings.json     # pairs, sources, margins, gas limits
export EDDA_KEY=0x...                               # the wallet set as the hook's updater
export EDDA_LLM_KEY=...                             # optional: without it the agent only takes notes
export FINNHUB_KEY=...                              # optional: without it the feeds skip Finnhub
./run.sh bot/settings.json --port 8794 --pairs 1    # bot, agent, feeds and page; each restarts after a crash
.venv/bin/python -m bot.control start --by me       # start quoting
```

Other commands: `python -m bot.control stop|wide|normal`, and
`python -m bot.control window --title "Earnings" --pair MSFT/USDG --in 60 --minutes 120`.
The agent also reads text files dropped into `state/news/` by hand.

The model call uses the OpenAI chat format (`agent.url`, `agent.model` in the settings), so any compatible
endpoint works. The default is OpenAI `gpt-6.1-terra` without reasoning, about 0.0004 $ per message and 0.001 $
per stop analysis. Model calls stop for the rest of the UTC day once they cost `agent.max_usd_per_day` (0.10 $).

## Test without funds

Needs [Foundry](https://getfoundry.sh) (`anvil`) and Node.js for the page test.

```sh
.venv/bin/python dev/test.py      # quote encoding, fills, book, agent against a fake model
.venv/bin/python dev/check.py     # end to end on a local fork of the chain, about two minutes
.venv/bin/python dev/fork.py start   # a fork where a test key is the updater, for trying things by hand
```
