// Settings of the page. URL parameters override some of them, for example ?pool=MSFT&range=900.
// The data comes from the bot's files on the page server (js/sources/bot.js).

export const config = {
  /** How often the page asks the server, and when its data counts as old. */
  pollMs: 2000,
  statusStaleSec: 20,

  /** Names of the price sources, keyed by the ids in the bot's settings. */
  feedNames: { hyperliquid: 'Hyperliquid', lighter: 'Lighter perp', lighter_spot: 'Lighter spot' },
  /** A source older than this counts as delayed. */
  feedDelayedSec: 5,

  /**
   * Gas of one quote update with the hook, and of moving the liquidity of one pool without it (remove and add
   * again). Measured in the hook's tests: 26,914 for one word, 1,201,065 for nine pools.
   */
  gas: { perUpdate: 26914, withoutHookPerPool: Math.round(1201065 / 9) },

  /**
   * The pool price of a hook pool is where its liquidity is parked, not a market price: the hook's fee makes
   * the price a swap gets. So no line for it.
   */
  poolPriceLine: false,

  /** Pools whose liquidity is all in the quote token: they buy the stock, the ask is the hook's price only. */
  bidOnly: ['MSFT'],

  /** Restarts the agent may ask for in a day (bot/checks.py). */
  restartLimit: 5,
  agentActivity: 'Watching the bot and these sources',

  /** Shown in the header when the backend sends no meta.chain. */
  chainName: 'Robinhood Chain',

  /**
   * Where hashes, pool IDs and markets link to. {tx}, {block}, {address}, {poolId} and {market}
   * are replaced. An empty string hides that kind of link.
   */
  links: {
    explorerName: 'Blockscout',
    tx: 'https://robinhoodchain.blockscout.com/tx/{tx}',
    block: 'https://robinhoodchain.blockscout.com/block/{block}',
    address: 'https://robinhoodchain.blockscout.com/address/{address}',
    pool: 'https://app.uniswap.org/explore/pools/robinhood/{poolId}',
    hook: 'https://app.uniswap.org/explore/hooks/robinhood/{address}',
    /** Market pages of the price feeds, keyed by feed id. {market} comes from pools.*.markets. */
    markets: {
      hyperliquid: 'https://app.hyperliquid.xyz/trade/{market}',
    },
  },

  /** Used when the backend sends no heartbeat.limitSec. */
  heartbeatLimitSec: 300,

  /** Chart ranges in seconds, and the one selected first. */
  chartRanges: [300, 900, 3600],
  chartRange: 900,

  /** Line colors of the reference price feeds, keyed by feed id. Other feeds take the fallbacks in order. */
  feedColors: { hyperliquid: '#7754F6', lighter: '#2B79F0', lighter_spot: '#0E7490' },
  fallbackFeedColors: ['#0E7490', '#C2410C', '#4D7C0F', '#6B7280'],

  /** Ranges of the operator controls. The backend must still validate every action. */
  limits: {
    normalSpreadBps: [40, 200],
    wideSpreadBps: [100, 204],
    restartLimit: [0, 9],
  },

  /**
   * Optional. Runs before the 'signIn' action and returns extra arguments for the backend,
   * for example a wallet signature. See README.md, "Operator sign-in".
   * @type {null | (() => Promise<Record<string, unknown>>)}
   */
  operatorAuth: null,
};

/** Returns a copy of base with the URL parameters applied. */
export function withUrlOverrides(base, search = globalThis.location?.search ?? '') {
  const q = new URLSearchParams(search);
  const out = { ...base };
  const range = Number(q.get('range'));
  if (out.chartRanges.includes(range)) out.chartRange = range;
  return out;
}
