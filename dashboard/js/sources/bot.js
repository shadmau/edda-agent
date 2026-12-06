// Polls the bot's files from the page server and turns them into dashboard messages:
// snapshot first, then patches, ticks for chart samples, and write/event/fill for new log lines.
// Actions go to the page server, only accepted on the operator port.
import { day, hm } from '../format.js';

const EVENT_KINDS = new Set(['agent', 'window', 'restart', 'restart_refused', 'stop', 'start', 'refused', 'mode', 'alarm', 'setting']);
const SETTINGS = {
  margin_bp: (v) => `Normal spread set to ${2 * v} bps`,
  wide_margin_bp: (v) => `Wide spread set to ${2 * v} bps`,
  restart_limit: (v) => `Restart limit set to ${v} a day`,
};

const symbolOf = (pair) => String(pair || '').split('/')[0];
const ms = (t) => Math.round(t * 1000);

async function getJson(path) {
  const r = await fetch(path, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

/** The outside sources the agent reads (bot/feeds.py): fine if read within three of their intervals and not failed since. */
function agentSources(feeds, now) {
  return (feeds?.sources || []).map((x) => ({
    id: x.id, name: x.name, url: x.page || null, checked: x.ok_t ? ms(x.ok_t) : null,
    ok: Boolean(x.ok_t) && !(x.err_t > x.ok_t) && now - x.ok_t < 3 * x.every_s + 60,
  }));
}

/** How a pool shows: quoting, wide, stale, halted or paused. */
function poolStatus(status, p) {
  if (p.quote === 'normal') return 'quoting';
  if (p.quote === 'wide') return 'wide';
  if (p.quote === 'stale') return 'stale';
  return status.state.reason === 'stop command' ? 'paused' : 'halted';
}

function pools(status) {
  const out = {};
  for (const p of status.pairs) {
    const id = symbolOf(p.name);
    const markets = {};
    for (const s of p.sources || []) if (s.market != null) markets[s.id] = String(s.market);
    out[id] = {
      symbol: id,
      quote: String(p.name).split('/')[1] || 'USDG',
      slot: Math.round((p.shift || 0) / 24),
      status: poolStatus(status, p),
      note: p.mode_reason || (status.state.name === 'stopped' ? status.state.reason : null),
      bid: p.bid ?? null,
      ask: p.ask ?? null,
      fair: p.fair ?? undefined,
      poolId: p.pool_id,
      markets,
      decimals: 2,
    };
  }
  return out;
}

function feeds(status, cfg) {
  const out = {};
  for (const p of status.pairs) {
    for (const s of p.sources || []) {
      const f = (out[s.id] ??= { name: cfg.feedNames[s.id] || s.id, status: 'live', lagMs: 0, marketsLive: 0, marketsTotal: 0 });
      const fresh = p.refs && s.id in p.refs;
      f.marketsTotal += 1;
      f.marketsLive += fresh ? 1 : 0;
      f.lagMs = Math.max(f.lagMs, Math.round(s.age_s * 1000));
      if (!fresh) f.status = 'down';
      else if (s.age_s > cfg.feedDelayedSec && f.status === 'live') f.status = 'delayed';
    }
  }
  return out;
}

function agreement(status) {
  const apart = status.pairs.find((p) => (p.mode_reason || '').includes('apart'));
  return apart ? { status: 'diverging', note: `${symbolOf(apart.name)}: ${apart.mode_reason}` } : { status: 'ok' };
}

function windows(status, now) {
  const out = {};
  for (const w of status.windows || []) {
    out[w.id] = {
      pool: w.pair ? symbolOf(w.pair) : null,
      from: ms(w.from),
      to: ms(w.to),
      title: w.title,
      reason: w.reason || undefined,
      state: now < w.from ? 'approved' : now < w.to ? 'active' : 'done',
      sources: (w.sources || []).filter((s) => s.url),
    };
  }
  return out;
}

function book(status) {
  let pnl = 0;
  let cash = 0;
  const inventory = {};
  for (const p of status.pairs) {
    const b = p.book || {};
    pnl += b.pnl || 0;
    cash += b.cash || 0;
    inventory[symbolOf(p.name)] = { qty: b.qty || 0 };
  }
  return { pnl: { today: pnl }, inventory, cash: { asset: 'USDG', amount: cash } };
}

/** Everything that comes from status.json, as one partial state. */
function fromStatus(status, cfg, lastGas) {
  const now = status.t;
  const n = status.pairs.length;
  return {
    meta: { chain: cfg.chainName, block: status.last_tx?.block ?? undefined, serverTime: ms(now) },
    contracts: { hook: status.hook, bot: status.updater, poolManager: status.pool_manager },
    pools: pools(status),
    heartbeat: { lastWriteAt: status.word ? ms(status.word.written) : null, limitSec: status.max_age_s ?? cfg.heartbeatLimitSec,
      staleFee: status.stale_fee ?? undefined },
    gas: {
      perUpdate: status.last_tx?.gas_used || lastGas || cfg.gas.perUpdate,
      baseline: cfg.gas.withoutHookPerPool * n,
      baselineLabel: `Moving liquidity in ${n} pool${n === 1 ? '' : 's'}`,
      updatesToday: (status.day?.updates || 0) + (status.day?.heartbeats || 0),
    },
    sources: { feeds: feeds(status, cfg), agreement: agreement(status) },
    book: book(status),
    settings: {
      // bot margin = distance from fair, page shows the full spread
      normalSpreadBps: 2 * status.margin_bp,
      wideSpreadBps: 2 * status.wide_margin_bp,
      restartLimit: status.restart_limit ?? cfg.restartLimit,
      paused: status.state.name === 'stopped' && status.state.reason === 'stop command',
    },
    viewer: { role: 'public' },
  };
}

function point(x) {
  const u = x.uniswap;
  return {
    uniswap: u || undefined,
    uni: u ? (u.buy + u.sell) / 2 : undefined,
    t: ms(x.t),
    bid: x.bid,
    ask: x.ask,
    fair: x.fair ?? undefined,
    refs: x.refs || {},
    mode: x.mode === 'normal' || x.mode === 'wide' || x.mode === 'stale' ? x.mode : 'off',
  };
}

function write(e) {
  return { tx: e.hash, t: ms(e.block_t ?? e.t), block: e.block ?? undefined, gas: e.gas_used ?? undefined };
}

function fill(e) {
  return { id: `${e.tx}-${e.block}-${e.qty}`, t: ms(e.t), pool: symbolOf(e.pair), side: e.side, qty: e.qty, price: e.price, tx: e.tx };
}

/** 'agent', 'operator' (page or CLI) or undefined (the bot itself). */
const who = (by) => (by === 'agent' ? 'agent' : by === 'operator' || by === 'user' ? 'operator' : undefined);

/** One log line as an agent feed entry, or null. */
function feedEvent(e) {
  const base = { id: `e-${e.t}-${e.kind}`, t: ms(e.t), pool: e.pair ? symbolOf(e.pair) : null, who: who(e.by) };
  switch (e.kind) {
    case 'agent':
      // a window decision also writes a 'window' line with times and sources: show that one; process starts are noise
      if (e.action === 'window' || String(e.title).startsWith('Agent started')) return null;
      return { ...base, who: 'agent', kind: e.action === 'window' ? 'window' : e.action === 'restart wanted' ? 'restart' : 'info',
        title: e.title, detail: e.detail, reason: e.reason };
    case 'window':
      return { ...base, kind: 'window', title: `Wide window set: ${e.title}`, reason: e.title,
        detail: `${day(ms(e.from))}, ${hm(ms(e.from))}–${hm(ms(e.to))}. ${e.reason || ''}`.trim(),
        sources: (e.sources || []).filter((s) => s.url) };
    case 'restart':
      return { ...base, kind: 'restart', title: 'Bot restarted after the checks passed', detail: e.reason, reason: 'restart' };
    case 'restart_refused':
      return { ...base, kind: 'info', title: 'Restart refused', detail: e.why };
    case 'stop':
      return e.reason === 'stop command'
        ? { ...base, who: 'operator', kind: 'operator', title: 'Operator paused quoting', detail: 'The quote is pulled in one write', reason: 'stopped' }
        : { ...base, kind: 'pull', title: 'Bot stopped, quotes expire', detail: e.reason, reason: e.reason };
    case 'start':
      return { ...base, kind: 'resume', title: 'Quoting started' };
    case 'refused':
      return { ...base, kind: 'info', title: 'Start refused', detail: e.reason };
    case 'mode':
      return e.mode === 'wide'
        ? { ...base, kind: 'widen', title: `${symbolOf(e.pair)} quotes wide`, detail: e.reason, reason: e.reason }
        : { ...base, kind: 'resume', title: `${symbolOf(e.pair)} back to the normal spread`, reason: 'normal' };
    case 'alarm':
      return { ...base, kind: 'info', title: 'Alarm', detail: e.text };
    case 'setting':
      return { ...base, who: who(e.by) || 'operator', kind: 'operator', title: SETTINGS[e.key]?.(e.value) || `${e.key} set to ${e.value}` };
    default:
      return null;
  }
}

export function createBotSource(cfg) {
  let timer = null;
  let started = false;
  let seriesSince = 0;
  let eventsSince = 0;
  let windowIds = new Set();
  const restartTimes = [];
  let lastGas = null;
  let lastStatusT = 0;
  let operatorPort = null;  // from config.json: may this page change settings
  // a short trip to the wide spread and back is one entry ("MSFT quoted wide for 4 s"), across polls too
  let openWiden = null;
  const fold = (list) => {
    const out = [];
    for (const e of list) {
      if (e.kind === 'resume' && openWiden?.pool === e.pool && e.t - openWiden.t <= 120_000) {
        const merged = { ...openWiden, title: `${e.pool} quoted wide for ${Math.max(1, Math.round((e.t - openWiden.t) / 1000))} s` };
        const i = out.indexOf(openWiden);
        if (i >= 0) out[i] = merged; else out.push(merged);  // from an earlier poll: the same id replaces it
        openWiden = null;
        continue;
      }
      if (e.kind === 'widen' || e.kind === 'resume') openWiden = e.kind === 'widen' ? e : null;
      out.push(e);
    }
    return out;
  };
  let role = 'public';
  let send = null;

  return {
    id: 'bot',

    start(dispatch, setStatus) {
      send = dispatch;
      async function poll() {
        try {
          if (operatorPort === null) {
            operatorPort = Boolean((await getJson('config.json').catch(() => ({}))).operator);
            if (operatorPort) role = 'operator';
          }
          const status = await getJson('status.json');
          if (!status || !status.pairs) throw new Error('the bot has not written a status yet');
          const [series, events, feedsRead] = await Promise.all([
            getJson(`series.json?since=${seriesSince}`),
            getJson(`events.json?since=${eventsSince}`),
            getJson('feeds.json').catch(() => null),
          ]);
          const sources = agentSources(feedsRead, status.t);
          const part = { ...fromStatus(status, cfg, lastGas), viewer: { role } };
          const wins = windows(status, status.t);
          const writes = events.filter((e) => (e.kind === 'update' || e.kind === 'heartbeat') && e.hash).map(write);
          const fills = events.filter((e) => e.kind === 'fill').map(fill);
          const feed = fold(events.filter((e) => EVENT_KINDS.has(e.kind)).map(feedEvent).filter(Boolean));
          const newRestarts = events.filter((e) => e.kind === 'restart').map((e) => ms(e.t)).filter((t) => !restartTimes.includes(t));
          restartTimes.push(...newRestarts);
          const today = new Date(ms(status.t)).toISOString().slice(0, 10);
          const restarts = restartTimes.filter((t) => new Date(t).toISOString().slice(0, 10) === today);
          if (writes.length) lastGas = writes[writes.length - 1].gas || lastGas;

          if (!started) {
            const seriesById = {};
            for (const x of series) (seriesById[symbolOf(x.pair)] ??= []).push(point(x));
            dispatch({ type: 'snapshot', state: {
              ...part,
              series: seriesById,
              writes: writes.slice().reverse(),
              events: feed.slice().reverse(),
              fills: fills.slice().reverse(),
              agent: { activity: cfg.agentActivity, windows: wins, restarts, sources },
            } });
            started = true;
          } else {
            const gone = {};
            for (const id of windowIds) if (!(id in wins)) gone[id] = null;
            dispatch({ type: 'patch', patch: { ...part, agent: { windows: { ...gone, ...wins }, restarts, sources } } });
            for (const x of series) dispatch({ type: 'tick', pool: symbolOf(x.pair), point: point(x) });
            for (const w of writes) dispatch({ type: 'write', write: w });
            for (const e of feed) dispatch({ type: 'event', event: e });
            for (const f of fills) dispatch({ type: 'fill', fill: f });
          }
          windowIds = new Set(Object.keys(wins));
          if (series.length) seriesSince = series[series.length - 1].t;
          if (events.length) eventsSince = events[events.length - 1].t;
          const fresh = Date.now() / 1000 - status.t < cfg.statusStaleSec;
          if (status.t !== lastStatusT || !fresh) setStatus({ state: fresh ? 'live' : 'reconnecting' });
          lastStatusT = status.t;
        } catch (err) {
          setStatus({ state: started ? 'reconnecting' : 'connecting' });
        }
      }
      poll();
      timer = setInterval(poll, cfg.pollMs);
      return () => clearInterval(timer);
    },

    retryNow() {},

    async act(name, args = {}) {
      if (!operatorPort) throw new Error('Only the operator can change settings.');
      if (name === 'signIn' || name === 'signOut') {
        role = name === 'signIn' ? 'operator' : 'public';
        send?.({ type: 'patch', patch: { viewer: { role } } });
        return;
      }
      const r = await fetch('act', { method: 'POST', headers: { 'content-type': 'application/json', 'x-edda': '1' },
        body: JSON.stringify({ name, args }) });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(out.error || `The server said ${r.status}.`);
    },
  };
}
