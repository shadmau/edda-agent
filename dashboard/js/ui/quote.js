// The selected pool: big fair price (live), bid, ask, spread, its Uniswap pool and the transaction
// that set the quote, chart legend and range buttons.
import { $, attr, h, keyed, replay, show, text, tick } from './dom.js';
import { poolStatus, setMark } from './status.js';
import { setCopy, setLink, setTxLink } from './links.js';
import { latestWrite } from './writes.js';
import { bps, int, price, rangeLabel, shortHash } from '../format.js';

export function createQuote(ctx) {
  const { b, links } = ctx;
  const legend = $('#legend');
  const range = $('#range');
  const statusMark = b.statusPill.querySelector('.mark');
  let shownTx = null;
  let shownTxPool = null;

  function renderChain(state, pool) {
    const id = pool?.poolId;
    setLink(b.poolLink, id ? links.pool(id) : null, id ? shortHash(id) : '–', id ? `Open the ${pool.symbol} / ${pool.quote || 'USDG'} pool on Uniswap` : null);
    setCopy(b.poolCopy, id, pool ? `${pool.symbol} pool ID` : null);

    const w = pool ? latestWrite(state.writes, pool.id) : null;
    setTxLink(b.quoteTx, links, w?.tx, w ? `Open the transaction that set this quote in ${links.explorer}` : null);
    text(b.quoteTxNote, w && Number.isFinite(w.block) ? `block ${int(w.block)}` : '');
    // A new transaction lights up briefly, unless the viewer just switched pools.
    if (w?.tx && w.tx !== shownTx && shownTxPool === ctx.ui.pool && !ctx.ui.reducedMotion) replay(b.quoteTx, 'is-new');
    shownTx = w?.tx ?? null;
    shownTxPool = ctx.ui.pool;
  }

  for (const sec of ctx.cfg.chartRanges) {
    range.append(h('button', { type: 'button', class: 'seg-btn', 'data-range': sec, 'aria-pressed': 'false', text: rangeLabel(sec) }));
  }
  range.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-range]');
    if (btn) ctx.setUi({ range: Number(btn.dataset.range) });
  });

  function legendItems(state) {
    const feeds = Object.entries(state.sources?.feeds || {});
    return [
      { key: 'band', label: 'edda bid and ask', cls: 'sw sw-band' },
      { key: 'fair', label: 'Fair price', cls: 'sw sw-fair' },
      ...feeds.map(([id, f]) => ({ key: `feed-${id}`, label: f.name || id, cls: 'sw', color: ctx.feedColor(id) })),
      ...(ctx.cfg.uniswapLine ? [{ key: 'uni', label: ctx.cfg.uniswapLine, cls: 'sw sw-uni' }] : []),
      { key: 'fill', label: 'Fill', cls: 'sw sw-fill' },
    ];
  }

  return {
    render(state, prev) {
      const pool = state.pools[ctx.ui.pool];
      for (const btn of range.children) attr(btn, 'aria-pressed', String(Number(btn.dataset.range) === ctx.ui.range));

      if (!prev || state.sources !== prev.sources) {
        keyed(legend, legendItems(state), (i) => i.key,
          (i) => h('li', {}, [h('span', { class: i.cls, 'aria-hidden': 'true' }), h('span')]),
          (node, i) => {
            if (i.color) node.firstChild.style.setProperty('--c', i.color);
            text(node.lastChild, i.label);
          });
      }

      if (!pool) {
        text(b.pair, state.ready ? 'No pools yet' : 'Loading');
        for (const k of ['poolName', 'statusText', 'bid', 'ask', 'spread']) text(b[k], '');
        text(b.mid, '–');
        show(b.statusPill, false);
        renderChain(state, null);
        return;
      }
      if (!prev || state.writes !== prev.writes || state.pools !== prev.pools) renderChain(state, pool);
      if (prev && state.pools === prev.pools && prev.pools[ctx.ui.pool]) return;

      const st = poolStatus(pool.status);
      const quoted = Number.isFinite(pool.bid) && Number.isFinite(pool.ask);
      text(b.pair, `${pool.symbol} / ${pool.quote || 'USDG'}`);
      text(b.poolName, [pool.name, pool.kind].filter(Boolean).join(', '));
      show(b.statusPill, true);
      attr(b.statusPill, 'data-tone', st.tone);
      setMark(statusMark, st);
      text(b.statusText, st.label);
      text(b.statusNote, pool.note || '');
      show(b.statusNote, Boolean(pool.note));
      const live = pool.fair ?? pool.mid;
      const liveDec = (pool.decimals ?? 2) + 1;  // one more decimal than the quote, so small moves show
      text(b.mid, price(live, liveDec));
      tick(b.mid, Number(price(live, liveDec).replace(/,/g, '')), !ctx.ui.reducedMotion);
      attr(b.mid, 'data-stale', quoted ? null : 'true');
      attr(b.mid, 'title', 'Fair price, live from the price sources. Bid and ask change only when the bot writes a new quote.');
      text(b.bid, quoted ? price(pool.bid, pool.decimals) : 'Pulled');
      text(b.ask, quoted ? price(pool.ask, pool.decimals) : 'Pulled');
      const askOnly = quoted && Boolean(ctx.cfg.bidOnly?.includes(pool.symbol));
      show(b.askNote, askOnly);
      attr(b.askFig, 'title', askOnly ? `The hook's ask. This pool's liquidity is in ${pool.quote || 'USDG'}, so it buys ${pool.symbol} and holds none to sell at this price.` : null);
      text(b.spread, quoted ? bps(pool.spreadBps) : '–');
      attr(b.spread, 'data-tone', quoted ? st.tone : null);
      document.title = `${pool.symbol} ${price(live, liveDec)} | edda`;
    },
  };
}
