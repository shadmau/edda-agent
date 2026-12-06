// Side panel: heartbeat of the quote writes and their transactions, gas per update, price sources.
import { $, attr, css, h, keyed, replay, show, text } from './dom.js';
import { AGREEMENT, FEED_STATUS, mark, poolStatus, POOL_STATUS, setMark } from './status.js';
import { setLink, setTxLink } from './links.js';
import { compact, hms, int, isNum, seconds } from '../format.js';

const RING = 2 * Math.PI * 82;
const WRITES_SHOWN = 4;

export function createHealth(ctx) {
  const { b, links } = ctx;
  const ring = b.hbRing;
  const arc = ring.querySelector('.hb-arc');
  const counts = $('#status-counts');
  const feedList = $('#feed-list');
  const writeList = $('#write-list');
  arc.style.strokeDasharray = RING.toFixed(1);

  function renderWrites(state) {
    const list = (state.writes || []).slice(0, WRITES_SHOWN);
    show(b.writesEmpty, state.ready && list.length === 0);
    keyed(writeList, list, (w) => w.tx,
      () => h('li', { class: 'write' }, [h('time', { class: 'write-time num' }), h('a', { class: 'ref num' }), h('span', { class: 'write-gas num' })]),
      (node, w) => {
        const [time, link, gas] = node.children;
        text(time, hms(w.t));
        attr(time, 'datetime', new Date(w.t).toISOString());
        setTxLink(link, links, w.tx, `${isNum(w.block) ? `Block ${int(w.block)}. ` : ''}Open in ${links.explorer}`);
        text(gas, isNum(w.gas) ? `${int(w.gas)} gas` : '');
      });
  }

  function renderCounts(state) {
    const tally = {};
    for (const p of Object.values(state.pools)) tally[p.status] = (tally[p.status] || 0) + 1;
    const items = Object.keys(POOL_STATUS).filter((s) => tally[s]).map((s) => ({ s, n: tally[s] }));
    keyed(counts, items, (i) => i.s,
      (i) => h('li', {}, [mark(poolStatus(i.s)), h('span')]),
      (node, i) => text(node.lastChild, `${i.n} ${poolStatus(i.s).label.toLowerCase()}`));
  }

  function renderGas(state) {
    const g = state.gas || {};
    const ratio = g.baseline > 0 ? g.perUpdate / g.baseline : 0;
    text(b.gasEdda, int(g.perUpdate));
    text(b.gasBase, int(g.baseline));
    text(b.gasBaseLabel, g.baselineLabel || 'Moving liquidity');
    css(b.gasEddaBar, 'width', `${(ratio * 100).toFixed(2)}%`);
    text(b.gasLess, g.baseline > 0 ? `${Math.round((1 - ratio) * 100)}% less gas` : '');
    text(b.gasSaved, g.baseline > 0 ? compact((g.baseline - g.perUpdate) * (g.updatesToday || 0)) : '–');
    text(b.gasUpdates, int(g.updatesToday));
  }

  function feedRows(state) {
    const pool = state.pools[ctx.ui.pool];
    const rows = Object.entries(state.sources?.feeds || {}).map(([id, f]) => {
      const st = FEED_STATUS[f.status] || FEED_STATUS.down;
      const lag = isNum(f.lagMs) ? `${seconds(f.lagMs)} s behind` : null;
      const markets = isNum(f.marketsLive) && isNum(f.marketsTotal) ? `${f.marketsLive} of ${f.marketsTotal} markets live` : null;
      const market = pool?.markets?.[id] || null;
      return { id, name: f.name || id, st, note: [f.note || lag, markets].filter(Boolean).join(', '), market, url: market ? links.market(id, market) : null };
    });
    const ag = state.sources?.agreement;
    if (ag) rows.push({ id: '__agreement', name: 'Agreement', st: AGREEMENT[ag.status] || AGREEMENT.ok, note: ag.note || 'Sources agree within tolerance' });
    return rows;
  }

  let feedsPool = null;

  return {
    render(state, prev) {
      if (!prev || state.pools !== prev.pools) renderCounts(state);
      if (!prev || state.gas !== prev.gas) renderGas(state);
      if (!prev || state.writes !== prev.writes) renderWrites(state);
      const poolMarkets = state.pools[ctx.ui.pool]?.markets;
      if (!prev || state.sources !== prev.sources || poolMarkets !== feedsPool) {
        feedsPool = poolMarkets;
        keyed(feedList, feedRows(state), (r) => r.id,
          () => h('li', { class: 'feed-row' }, [
            h('span', { class: 'feed-name' }, [h('span'), h('a', { class: 'ref num feed-mkt' })]),
            h('span', { class: 'feed-state' }, [mark(FEED_STATUS.live), h('span')]),
            h('span', { class: 'feed-note' }),
          ]),
          (node, r) => {
            const [name, stateEl, note] = node.children;
            text(name.firstChild, r.name);
            show(name.lastChild, Boolean(r.market));
            if (r.market) setLink(name.lastChild, r.url, r.market, r.url ? `Open ${r.market} on ${r.name}` : null);
            attr(stateEl, 'data-tone', r.st.tone);
            setMark(stateEl.firstChild, r.st);
            text(stateEl.lastChild, r.st.label);
            text(note, r.note);
          });
      }
      const n = Object.keys(state.pools).length;
      const limit = state.heartbeat?.limitSec || ctx.cfg.heartbeatLimitSec;
      const staleFee = state.heartbeat?.staleFee;
      text(b.hbNote, n ? `${n === 1 ? 'One write refreshes the quote' : `One write refreshes all ${n} quotes`}. `
        + `A quote older than ${limit} s is stale${isNum(staleFee) ? `, and swaps pay the stale fee of ${staleFee / 1e4} %` : ''}.` : '');

      const w = state.heartbeat?.lastWriteAt;
      if (prev && w && w !== prev.heartbeat?.lastWriteAt && !ctx.ui.reducedMotion) replay(ring, 'is-beat');
    },

    frame(now, state) {
      const hb = state.heartbeat || {};
      const limit = (hb.limitSec || ctx.cfg.heartbeatLimitSec) * 1000;
      const paused = Boolean(state.settings?.paused);
      const known = isNum(hb.lastWriteAt) && state.ready;
      const age = known ? Math.max(0, now - hb.lastWriteAt) : null;
      const frac = age == null || paused ? 0 : Math.min(1, age / limit);
      const tone = paused || age == null ? 'grey' : age >= limit ? 'red' : frac > 0.6 ? 'amber' : 'teal';
      attr(ring, 'data-tone', tone);
      css(arc, 'stroke-dashoffset', (RING * (1 - frac)).toFixed(1));
      text(b.hbAge, paused ? 'Off' : age == null ? '–' : seconds(age));
      show(b.hbUnit, !paused && age != null);
      text(b.hbCap, paused ? 'quoting paused' : age != null && age >= limit ? 'quotes expired' : 'since last write');
    },
  };
}
