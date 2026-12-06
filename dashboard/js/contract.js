// The data contract between a data source and the dashboard.
//
// The UI renders only from one EddaState object. A source keeps it current with six messages:
//
//   { type: 'snapshot', state }      the full state; send it first and after every reconnect
//   { type: 'patch', patch }         a JSON Merge Patch (RFC 7396) on the state
//   { type: 'tick', pool, point }    one chart sample for a pool; it also updates that pool's live quote
//   { type: 'write', write }         one quote transaction: the bot wrote the storage slot
//   { type: 'event', event }         one new decision of the agent
//   { type: 'fill', fill }           one new fill
//
// All times are milliseconds since the Unix epoch. Prices are in the quote asset.

/** @typedef {'quoting' | 'wide' | 'stale' | 'halted' | 'paused'} PoolStatus */

/**
 * @typedef {Object} Pool
 * @property {string} symbol          Ticker, e.g. "NVDA"
 * @property {string} [name]          e.g. "Nvidia"
 * @property {string} [kind]          e.g. "tokenized stock"
 * @property {string} quote           Quote asset, e.g. "USDG"
 * @property {number} slot            Position 0..8 inside the hook's storage slot; sets the order in the UI
 * @property {PoolStatus} status
 * @property {string} [note]          Short reason for the status, e.g. "agent window until 15:00"
 * @property {number | null} bid      Quoted bid; null when quotes are pulled
 * @property {number | null} ask      Quoted ask; null when quotes are pulled
 * @property {number} [mid]           Derived from bid and ask. Keeps its last value while quotes are pulled
 * @property {number | null} [spreadBps]  Derived from bid and ask
 * @property {number} [fair]          The bot's fair price
 * @property {string} [poolId]        Uniswap v4 PoolId (bytes32 hex). Shown with a link to the pool on Uniswap
 * @property {Record<string, string>} [markets]  The market each feed reads for this pool, keyed by feed id,
 *                                    e.g. { hyperliquid: 'xyz:NVDA', lighter: 'NVDA' }. Shown as links to the venue
 * @property {number} [decimals]      Price decimals in the UI, default 2
 */

/**
 * One quote transaction. The bot writes the hook's storage slot, which refreshes every quote in it at once.
 * @typedef {Object} Write
 * @property {string} tx              Transaction hash
 * @property {number} t               Block time
 * @property {number} [block]
 * @property {number} [gas]           Gas used
 * @property {string[]} [pools]       Pool ids this write refreshed. Leave out when it refreshed all of them
 */

/**
 * A page the agent read before it decided, e.g. a filing, an article or a venue's market page.
 * Only http and https links are shown.
 * @typedef {Object} Source
 * @property {string} name            Short label, e.g. "SEC filings" or "Hyperliquid xyz:NVDA"
 * @property {string} url
 */

/**
 * One chart sample. Send one per pool whenever something changes, at least every few seconds.
 * @typedef {Object} Point
 * @property {number} t
 * @property {number | null} bid
 * @property {number | null} ask
 * @property {number} [fair]                     The bot's fair price
 * @property {number} [uni]                      Last Uniswap pool price
 * @property {Record<string, number>} [refs]     Reference prices keyed by feed id, e.g. { hyperliquid: 184.05 }
 * @property {'normal' | 'wide' | 'stale' | 'off'} [mode]  How edda quoted at that moment. Default 'normal'
 */

/**
 * @typedef {Object} Feed
 * @property {string} name
 * @property {'live' | 'delayed' | 'down'} status
 * @property {number} [lagMs]
 * @property {number} [marketsLive]
 * @property {number} [marketsTotal]
 * @property {string} [note]          e.g. "META is 14 s behind"
 */

/**
 * @typedef {Object} AgentWindow
 * @property {string | null} pool     Pool id, or null for all pools
 * @property {number} from
 * @property {number} to
 * @property {string} title           e.g. "NVDA earnings"
 * @property {string} [reason]
 * @property {'pending' | 'approved' | 'rejected' | 'active' | 'done'} state
 * @property {Source[]} [sources]     What the agent based the window on
 */

/**
 * @typedef {Object} AgentEvent
 * @property {string} id
 * @property {number} t
 * @property {'window' | 'widen' | 'pull' | 'stale' | 'restart' | 'resume' | 'operator' | 'info'} kind
 * @property {string | null} [pool]
 * @property {string} title           One line, e.g. "Scheduled a wide window for NVDA"
 * @property {string} [detail]        The agent's reasoning in one or two sentences
 * @property {string} [reason]        A few words for chart labels, e.g. "Hyperliquid fell 9 s behind"
 * @property {Source[]} [sources]     News, filings or feeds the decision rests on
 * @property {string} [tx]            The quote transaction that carried the decision out, if any
 */

/**
 * @typedef {Object} Fill
 * @property {string} id
 * @property {number} t
 * @property {string} pool
 * @property {'buy' | 'sell'} side    From edda's side: it buys at the bid and sells at the ask
 * @property {number} qty
 * @property {number} price
 * @property {string} [tx]            The swap's transaction hash
 */

/**
 * @typedef {Object} EddaState
 * @property {{ chain?: string, block?: number, serverTime?: number }} meta
 * @property {{ hook?: string, bot?: string, poolManager?: string }} contracts   Addresses on the chain
 * @property {Record<string, Pool>} pools                    Keyed by pool id
 * @property {Record<string, Point[]>} series                Chart history keyed by pool id, oldest first
 * @property {Write[]} writes                                 Quote transactions, newest first. Send the same span as series
 * @property {{ lastWriteAt: number | null, limitSec: number }} heartbeat   A write message also moves lastWriteAt
 * @property {{ perUpdate: number, baseline: number, baselineLabel?: string, updatesToday: number }} gas
 * @property {{ feeds: Record<string, Feed>, agreement?: { status: 'ok' | 'diverging', note?: string } }} sources
 * @property {{ activity?: string, windows: Record<string, AgentWindow>, restarts: number[] }} agent
 * @property {AgentEvent[]} events                           Newest first
 * @property {Fill[]} fills                                   Newest first
 * @property {{ pnl: { today: number, spread?: number, drift?: number }, inventory: Record<string, { qty: number, target?: number }>, cash?: { asset: string, amount: number } }} book
 * @property {{ normalSpreadBps: number, wideSpreadBps: number, restartLimit: number, paused: boolean }} settings
 * @property {{ role: 'public' | 'operator', address?: string }} viewer
 * @property {boolean} ready                                 Set by the dashboard after the first snapshot
 */

// Actions the dashboard sends. A source answers by changing the state and resolving,
// or rejects with an Error whose message is shown to the user as is.
//
//   signIn           {} or whatever config.operatorAuth returns
//   signOut          {}
//   setSpread        { normalBps?: number, wideBps?: number }
//   setRestartLimit  { limit: number }
//   setPaused        { paused: boolean }
//   decideWindow     { id: string, decision: 'approve' | 'reject' }

export const POOL_STATUSES = ['quoting', 'wide', 'stale', 'halted', 'paused'];

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

/** @returns {EddaState} */
export function emptyState() {
  return {
    meta: {},
    contracts: {},
    pools: {},
    series: {},
    writes: [],
    heartbeat: { lastWriteAt: null, limitSec: 15 },
    gas: { perUpdate: 0, baseline: 0, updatesToday: 0 },
    sources: { feeds: {} },
    agent: { windows: {}, restarts: [] },
    events: [],
    fills: [],
    book: { pnl: { today: 0 }, inventory: {} },
    settings: { normalSpreadBps: 8, wideSpreadBps: 30, restartLimit: 5, paused: false },
    viewer: { role: 'public' },
    ready: false,
  };
}

/** Adds mid and spreadBps from bid and ask. */
export function derivePool(p) {
  const out = { ...p };
  if (isNum(p.bid) && isNum(p.ask)) {
    out.mid = (p.bid + p.ask) / 2;
    out.spreadBps = out.mid ? ((p.ask - p.bid) / out.mid) * 1e4 : null;
  } else {
    out.spreadBps = null;
  }
  return out;
}

const byTimeDesc = (list) => (Array.isArray(list) ? list.filter((x) => x && isNum(x.t)).sort((a, b) => b.t - a.t) : []);

/** Fills in defaults so the UI can rely on every slice being present. */
export function normalizeState(raw = {}) {
  const e = emptyState();
  const pools = {};
  for (const [id, p] of Object.entries(raw.pools || {})) {
    pools[id] = derivePool({ id, symbol: id, quote: 'USDG', status: 'quoting', bid: null, ask: null, ...p });
  }
  const series = {};
  for (const [id, pts] of Object.entries(raw.series || {})) {
    if (Array.isArray(pts)) series[id] = pts.filter((p) => p && isNum(p.t)).sort((a, b) => a.t - b.t);
  }
  const writes = byTimeDesc(raw.writes).filter((w) => typeof w.tx === 'string');
  const lastWrite = writes[0]?.t;
  const heartbeat = { ...e.heartbeat, ...raw.heartbeat };
  if (isNum(lastWrite) && !(heartbeat.lastWriteAt >= lastWrite)) heartbeat.lastWriteAt = lastWrite;
  return {
    ...e,
    ...raw,
    meta: { ...e.meta, ...raw.meta },
    contracts: { ...raw.contracts },
    pools,
    series,
    writes,
    heartbeat,
    gas: { ...e.gas, ...raw.gas },
    sources: { ...e.sources, ...raw.sources, feeds: { ...raw.sources?.feeds } },
    agent: {
      ...e.agent,
      ...raw.agent,
      windows: { ...raw.agent?.windows },
      restarts: Array.isArray(raw.agent?.restarts) ? [...raw.agent.restarts] : [],
    },
    events: byTimeDesc(raw.events),
    fills: byTimeDesc(raw.fills),
    book: { ...e.book, ...raw.book, pnl: { ...e.book.pnl, ...raw.book?.pnl }, inventory: { ...raw.book?.inventory } },
    settings: { ...e.settings, ...raw.settings },
    viewer: { ...e.viewer, ...raw.viewer },
    ready: true,
  };
}

/** Lists what is missing or wrong in a state. The dashboard logs this once after the first snapshot. */
export function checkState(s) {
  const problems = [];
  const ids = Object.keys(s.pools || {});
  if (!ids.length) problems.push('pools is empty');
  for (const id of ids) {
    const p = s.pools[id];
    if (!POOL_STATUSES.includes(p.status)) problems.push(`pools.${id}.status "${p.status}" is not one of ${POOL_STATUSES.join(', ')}`);
    if (!isNum(p.slot)) problems.push(`pools.${id}.slot is missing; pools are sorted by it`);
    if (p.bid != null && !isNum(p.bid)) problems.push(`pools.${id}.bid must be a number or null`);
    if (!p.poolId) problems.push(`pools.${id}.poolId is missing, so the pool has no Uniswap link`);
  }
  if (!isNum(s.heartbeat?.lastWriteAt)) problems.push('heartbeat.lastWriteAt is missing');
  if (!s.writes?.length) problems.push('writes is empty: quote transactions appear as write messages arrive');
  if (!(s.gas?.baseline > 0)) problems.push('gas.baseline is missing, the gas comparison stays empty');
  for (const [id, w] of Object.entries(s.agent?.windows || {})) {
    if (!(isNum(w.from) && isNum(w.to) && w.to > w.from)) problems.push(`agent.windows.${id} needs numeric from < to`);
  }
  for (const id of ids) if (!s.series?.[id]?.length) problems.push(`series.${id} is empty, the chart fills up as ticks arrive`);
  return problems;
}
