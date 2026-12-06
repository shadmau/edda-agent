# Uniswap developer feedback

edda is a low-gas quoting hook for Uniswap v4 ([shadmau/edda](https://github.com/shadmau/edda)). One storage write sets the quotes for up to 9 pools, 98% less gas than moving the liquidity of 9 pools. edda-agent is the quoting bot with an AI risk agent that runs it live on Robinhood Chain ([shadmau/edda-agent](https://github.com/shadmau/edda-agent)).

## What we used

| Part of the stack | Where |
|---|---|
| v4 hook, `beforeSwap` returns the LP fee (override flag, no deltas) | [`EddaHook.sol` L199-L207](https://github.com/shadmau/edda/blob/main/src/EddaHook.sol#L199-L207) |
| v4 hook permissions: `beforeInitialize`, `beforeAddLiquidity`, `beforeSwap` | [`EddaHook.sol` L118-L122](https://github.com/shadmau/edda/blob/main/src/EddaHook.sol#L118-L122) |
| PoolManager `unlock` / `modifyLiquidity` for the parked liquidity | [`EddaLiquidity.sol` L167](https://github.com/shadmau/edda/blob/main/src/EddaLiquidity.sol#L167) |
| V4Quoter, to show that the quote equals the swap | [`EddaQuoter.t.sol` L24](https://github.com/shadmau/edda/blob/main/test/EddaQuoter.t.sol#L24) |
| PoolManager `extsload` (slot0) and `Swap` events for fills | [`chain.py` L79-L97](https://github.com/shadmau/edda-agent/blob/main/bot/chain.py#L79-L97) |
| Uniswap API `/v1/quote`, best route for $100 as a reference line | [`uniswap.py` L22-L30](https://github.com/shadmau/edda-agent/blob/main/bot/uniswap.py#L22-L30) |
| Uniswap API `/v1/swap`, Universal Router 2.1 and Permit2 | test swaps into the live pool (script not in the repo) |

Live on Robinhood Chain (4663): hook `0xedda504582bf2Ec41f6224971E02A781Da552880`, MSFT/USDG pool `0xfdff4ffd013e763f9f5f088c8ec51d967f68ddce8c90d17387fe0cbed2e73b70`.

## What worked well

- **Fee override from `beforeSwap`.** One storage word sets the price of every swap, and the liquidity never moves. A quote update costs 27-29k gas on Robinhood Chain, moving one position costs about 133k.
- **V4Quoter.** Our `beforeSwap` is `view` and does not read the caller, so V4Quoter returns exactly what the swap delivers. One test proves it.
- **Public router allowlist and denylist with reviewer notes** (`uniroute-public`). We read them while building the hook and dropped a fee keyed on the caller because of the note on quoter-exempt hooks. Clear rules made the hook simpler.
- **Uniswap API.** One POST returns the best route on Robinhood Chain, about 0.2 s per quote, and `X-Ratelimit-Limit` shows the limit (6/s). `hooksOptions` let us leave hook pools out when we bought tokens for the test swaps.
- **Universal Router and Permit2 with a hooked pool.** Three test swaps through the router filled at exactly our bid.

## What was hard

| Topic | What happened | Suggestion |
|---|---|---|
| Two routers on one chain | Universal Router 2.1.1 and 2.1.2 both carry flow on Robinhood Chain | Say in the deployments table which one new integrations should use |
| Testing routing before review | A hook that is not allowlisted gets no router flow and the API does not quote its pools, so we cannot see how the router would treat our pool until review is done | A preview mode: quote against a given hook or pool ID without sending flow |
