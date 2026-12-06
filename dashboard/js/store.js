// State container. reduce() is pure, runs in the browser and in Node.
import { derivePool, normalizeState } from './contract.js';

const MAX_EVENTS = 200;
const MAX_FILLS = 200;
const MAX_WRITES = 2000;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * JSON Merge Patch (RFC 7396): objects merge, arrays and values replace, null deletes.
 * Untouched branches keep their identity, so the UI can skip what did not change.
 */
export function mergePatch(target, patch) {
  if (!isObject(patch)) return patch;
  const base = isObject(target) ? target : {};
  let out = isObject(target) ? null : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      if (key in base) {
        out ??= { ...base };
        delete out[key];
      }
      continue;
    }
    const next = mergePatch(base[key], value);
    if (next !== base[key]) {
      out ??= { ...base };
      out[key] = next;
    }
  }
  return out ?? base;
}

function applyTick(state, id, point, opts) {
  if (!id || !point || typeof point.t !== 'number') return state;
  const prev = state.series[id] || [];
  const last = prev[prev.length - 1];
  let list;
  if (!last || point.t > last.t) list = prev.concat(point);
  else if (point.t === last.t) list = prev.slice(0, -1).concat(point);
  else return state; // older than what we have: ignore

  const cutoff = point.t - opts.keepMs;
  let start = 0;
  while (start < list.length && list[start].t < cutoff) start++;
  if (list.length - start > opts.maxPoints) start = list.length - opts.maxPoints;
  if (start) list = list.slice(start);

  let pools = state.pools;
  const pool = pools[id];
  if (pool) {
    const upd = { ...pool };
    if ('bid' in point) upd.bid = point.bid;
    if ('ask' in point) upd.ask = point.ask;
    if (typeof point.fair === 'number') upd.fair = point.fair;
    pools = { ...pools, [id]: derivePool(upd) };
  }
  return { ...state, series: { ...state.series, [id]: list }, pools };
}

function insertNewest(list, item, max, key = 'id') {
  if (!item || typeof item.t !== 'number') return list;
  const rest = item[key] == null ? list : list.filter((x) => x[key] !== item[key]);
  let i = 0;
  while (i < rest.length && rest[i].t > item.t) i++;
  const out = rest.slice(0, i).concat(item, rest.slice(i));
  return out.length > max ? out.slice(0, max) : out;
}

/** A quote transaction: kept as long as the chart history, and it moves the heartbeat. */
function applyWrite(state, write, opts) {
  if (!write || typeof write.tx !== 'string' || typeof write.t !== 'number') return state;
  let writes = insertNewest(state.writes || [], write, MAX_WRITES, 'tx');
  const cutoff = writes[0].t - opts.keepMs;
  let end = writes.length;
  while (end > 1 && writes[end - 1].t < cutoff) end--;
  if (end < writes.length) writes = writes.slice(0, end);
  const last = state.heartbeat?.lastWriteAt;
  const heartbeat = typeof last === 'number' && last >= write.t ? state.heartbeat : { ...state.heartbeat, lastWriteAt: write.t };
  return { ...state, writes, heartbeat };
}

/** Applies one protocol message. Returns the same object when nothing changed. */
export function reduce(state, msg, opts = { keepMs: 16 * 60e3, maxPoints: 2400 }) {
  switch (msg?.type) {
    case 'snapshot': {
      const next = normalizeState(msg.state);
      // A snapshot without history keeps what the chart already has.
      if (!msg.state?.series) next.series = state.series;
      if (!msg.state?.writes) next.writes = state.writes;
      if (!msg.state?.events) next.events = state.events;
      if (!msg.state?.fills) next.fills = state.fills;
      return next;
    }
    case 'patch': {
      if (!isObject(msg.patch)) return state;
      const next = mergePatch(state, msg.patch);
      if (next !== state && next.pools !== state.pools) {
        const pools = { ...next.pools };
        for (const id of Object.keys(msg.patch.pools || {})) {
          if (pools[id]) pools[id] = derivePool({ id, symbol: id, ...pools[id] });
        }
        next.pools = pools;
      }
      return next;
    }
    case 'tick':
      return applyTick(state, msg.pool, msg.point, opts);
    case 'write':
      return applyWrite(state, msg.write, opts);
    case 'event': {
      const events = insertNewest(state.events, msg.event, MAX_EVENTS);
      return events === state.events ? state : { ...state, events };
    }
    case 'fill': {
      const fills = insertNewest(state.fills, msg.fill, MAX_FILLS);
      return fills === state.fills ? state : { ...state, fills };
    }
    default:
      if (typeof console !== 'undefined') console.warn('[edda] unknown message', msg);
      return state;
  }
}

/**
 * Holds the state and tells subscribers at most once per animation frame.
 * Subscribers get (state, previousState) and can compare slices by identity.
 */
export function createStore(initial, opts = {}) {
  const ropts = { keepMs: opts.keepMs ?? 16 * 60e3, maxPoints: opts.maxPoints ?? 2400 };
  let state = initial;
  let shown = initial;
  let queued = false;
  let offset = 0;
  const subs = new Set();

  const flush = () => {
    queued = false;
    if (state === shown) return;
    const prev = shown;
    shown = state;
    for (const fn of subs) fn(state, prev);
  };

  return {
    get: () => state,
    /** Current time on the backend's clock (it sends meta.serverTime). */
    now: () => Date.now() + offset,
    dispatch(msg) {
      const serverTime = msg?.state?.meta?.serverTime ?? msg?.patch?.meta?.serverTime;
      if (typeof serverTime === 'number') offset = serverTime - Date.now();
      const next = reduce(state, msg, ropts);
      if (next === state) return;
      state = next;
      if (!queued) {
        queued = true;
        requestAnimationFrame(flush);
      }
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}
