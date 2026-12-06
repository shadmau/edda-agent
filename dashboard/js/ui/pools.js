// The strip of nine pools. A sweep runs along it with every heartbeat write,
// because one write refreshes all of them.
import { $, attr, h, keyed, replay, text, tick } from './dom.js';
import { mark, orderedPools, poolStatus, setMark } from './status.js';
import { price } from '../format.js';

export function createPools(ctx) {
  const list = $('#pool-list');
  const strip = list.closest('.pools');
  let shownPool = null;

  list.addEventListener('click', (e) => {
    const btn = e.target.closest('button.pool');
    if (btn) ctx.setUi({ pool: btn.dataset.key });
  });

  // empty slots: live reference price, not clickable, repainted at most every minGapMs
  const idle = ctx.cfg.inactivePools;
  const refs = {};   // newest mid per stock
  const shown = {};  // what the tile shows
  const timers = {};
  const shownAt = {};
  function onPrice(s, v) {
    refs[s] = v;
    if (timers[s]) return;
    const wait = Math.max(0, (shownAt[s] || 0) + (idle.minGapMs || 1000) - Date.now());
    timers[s] = setTimeout(() => {
      timers[s] = null;
      shownAt[s] = Date.now();
      if (shown[s] === refs[s]) return;
      shown[s] = refs[s];
      paint(ctx.store.get());
    }, wait);
  }
  let ws = null;
  let ping = null;
  let tries = 0;
  function connect() {
    if (!idle?.symbols?.length || document.hidden || ws) return;
    ws = new WebSocket(idle.ws);
    ws.onopen = () => {
      tries = 0;
      for (const s of idle.symbols) {
        ws.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'bbo', coin: `${idle.dex}:${s}` } }));
        if (refs[s] !== undefined) continue;
        fetch(idle.info, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'l2Book', coin: `${idle.dex}:${s}` }) })
          .then((r) => r.json())
          .then((book) => {
            const [bid, ask] = (book.levels || []).map((side) => Number(side[0]?.px));
            if (bid && ask && refs[s] === undefined) onPrice(s, (bid + ask) / 2);
          })
          .catch(() => {});
      }
      ping = setInterval(() => ws?.readyState === 1 && ws.send('{"method":"ping"}'), 50_000);
    };
    ws.onmessage = (e) => {
      const d = JSON.parse(e.data);
      const [bid, ask] = (d.channel === 'bbo' && d.data?.bbo) || [];
      if (bid && ask) onPrice(d.data.coin.split(':')[1], (Number(bid.px) + Number(ask.px)) / 2);
    };
    ws.onclose = () => {
      clearInterval(ping);
      ws = null;
      if (!document.hidden) setTimeout(connect, Math.min(30_000, 2000 * 2 ** tries++));
    };
  }
  document.addEventListener('visibilitychange', () => (document.hidden ? ws?.close() : connect()));
  connect();

  function tiles(state) {
    const live = orderedPools(state);
    const taken = new Set(live.map((p) => p.symbol));
    const free = (idle?.symbols || []).filter((s) => !taken.has(s)).slice(0, Math.max(0, 9 - live.length));
    return [...live, ...free.map((s, i) => ({ id: `idle-${s}`, symbol: s, idle: true, slot: live.length + i, px: shown[s] }))];
  }

  function paint(state) {
    keyed(list, tiles(state), (p) => p.id, create, (node, p) => (p.idle ? updateIdle(node, p) : update(node, p)));
  }

  function updateIdle(node, p) {
    const [sym, px, label] = node.children;
    text(sym.firstChild, p.symbol);
    setMark(sym.lastChild, { tone: 'grey', shape: 'ring' });
    text(px, Number.isFinite(p.px) ? price(p.px, 3) : '–');
    tick(px, p.px, !ctx.ui.reducedMotion);
    text(label, 'Not active');
    attr(node, 'title', `Slot ${p.slot + 1} of 9 in the same storage word. No pool yet. Price: Hyperliquid ${idle.dex}:${p.symbol}, middle of best bid and ask, live.`);
  }

  function create(p) {
    if (p.idle) {
      return h('div', { class: 'pool', 'data-idle': 'true' }, [
        h('span', { class: 'pool-sym' }, [h('span', { class: 'pool-name' }), mark({ tone: 'grey', shape: 'ring' })]),
        h('span', { class: 'pool-px num' }),
        h('span', { class: 'pool-st' }),
      ]);
    }
    return h('button', { type: 'button', class: 'pool' }, [
      h('span', { class: 'pool-sym' }, [h('span', { class: 'pool-name' }), mark(poolStatus('quoting'))]),
      h('span', { class: 'pool-px num' }),
      h('span', { class: 'pool-st' }),
    ]);
  }

  function update(node, p) {
    const st = poolStatus(p.status);
    const selected = p.id === ctx.ui.pool;
    attr(node, 'aria-pressed', String(selected));
    attr(node, 'data-tone', st.tone);
    const v = p.fair ?? p.mid;
    const dec = (p.decimals ?? 2) + 1;
    attr(node, 'aria-label', `${p.symbol}, ${price(v, dec)}, ${st.label}`);
    const [sym, px, label] = node.children;
    text(sym.firstChild, p.symbol);
    setMark(sym.lastChild, st);
    text(px, price(v, dec));
    tick(px, Number(price(v, dec).replace(/,/g, '')), !ctx.ui.reducedMotion);
    text(label, st.label);
  }

  function scrollToSelected(smooth) {
    const node = list.querySelector('.pool[aria-pressed="true"]');
    if (!node || list.scrollWidth <= list.clientWidth) return;
    const left = node.offsetLeft - (list.clientWidth - node.offsetWidth) / 2;
    list.scrollTo({ left: Math.max(0, left), behavior: smooth ? 'smooth' : 'auto' });
  }

  return {
    render(state, prev) {
      if (!prev || state.pools !== prev.pools) paint(state);
      if (ctx.ui.pool !== shownPool) {
        scrollToSelected(shownPool !== null);
        shownPool = ctx.ui.pool;
      }
      const w = state.heartbeat?.lastWriteAt;
      if (prev && w && w !== prev.heartbeat?.lastWriteAt && !ctx.ui.reducedMotion) replay(strip, 'is-beat');
    },
  };
}
