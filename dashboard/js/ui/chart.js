// Live SVG price chart. Bid/ask is a band drawn as steps (quotes only change on a write),
// colored by mode. Hover a step to see its transaction, click to open it.
import { hm, hms, int, isNum, price, rangeWords, shortHash, ZONE } from '../format.js';
import { h, show, text } from './dom.js';
import { writeAt } from './writes.js';

const NS = 'http://www.w3.org/2000/svg';
const TIME_STEPS = [5e3, 10e3, 15e3, 30e3, 60e3, 120e3, 180e3, 300e3, 600e3, 900e3];
const DEFS = `<defs>
<linearGradient id="edda-band" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#10B89D" stop-opacity=".38"/><stop offset="1" stop-color="#10B89D" stop-opacity=".16"/></linearGradient>
<linearGradient id="edda-wide" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F5A623" stop-opacity=".52"/><stop offset="1" stop-color="#F5A623" stop-opacity=".22"/></linearGradient>
<pattern id="edda-stale" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#9AA1BE" fill-opacity=".14"/><rect width="2" height="6" fill="#9AA1BE" fill-opacity=".5"/></pattern>
<clipPath id="edda-plot"><rect x="-2" y="0" width="0" height="0"/></clipPath>
</defs>`;

function el(tag, attrs, parent) {
  const node = document.createElementNS(NS, tag);
  if (attrs) for (const k in attrs) node.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(node);
  return node;
}
function set(node, attrs) {
  for (const k in attrs) {
    const v = String(attrs[k]);
    if (node.getAttribute(k) !== v) node.setAttribute(k, v);
  }
}
/** Reusable SVG nodes: begin(), next() as often as needed, end() hides the rest. */
function nodes(group, tag, cls) {
  const list = [];
  let used = 0;
  return {
    begin() { used = 0; },
    next() {
      let n = list[used];
      if (!n) {
        n = el(tag, cls ? { class: cls } : null, group);
        list.push(n);
      }
      if (n.style.display) n.style.display = '';
      used++;
      return n;
    },
    end() { for (let i = used; i < list.length; i++) list[i].style.display = 'none'; },
  };
}
function lowerBound(pts, t) {
  let lo = 0;
  let hi = pts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function niceStep(span, count) {
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
}
const fx = (n) => n.toFixed(1);
const fairOf = (p) => (isNum(p.fair) ? p.fair : isNum(p.bid) && isNum(p.ask) ? (p.bid + p.ask) / 2 : null);
const modeOf = (p) => (p.mode === 'off' || !isNum(p.bid) || !isNum(p.ask) ? 'off' : p.mode === 'wide' || p.mode === 'stale' ? p.mode : 'normal');

function linePath(pts, get, X, Y) {
  let d = '';
  let pen = false;
  for (const p of pts) {
    const v = get(p);
    if (isNum(v)) {
      d += `${pen ? 'L' : 'M'}${fx(X(p.t))} ${fx(Y(v))}`;
      pen = true;
    } else pen = false;
  }
  return d;
}
function stepPath(pts, get, X, Y) {
  let d = '';
  let pen = false;
  for (const p of pts) {
    const v = get(p);
    if (!isNum(v)) { pen = false; continue; }
    d += pen ? `H${fx(X(p.t))}V${fx(Y(v))}` : `M${fx(X(p.t))} ${fx(Y(v))}`;
    pen = true;
  }
  return d;
}

export function createChart(ctx) {
  const fig = document.getElementById('chart');
  const root = fig.querySelector('.chart-svg');
  const tip = fig.querySelector('.chart-tip');
  const empty = fig.querySelector('.chart-empty');
  const caption = ctx.b.chartLabel;

  root.innerHTML = DEFS;
  const clip = root.querySelector('#edda-plot rect');
  const gGrid = el('g', { class: 'c-grid' }, root);
  const gPlot = el('g', { 'clip-path': 'url(#edda-plot)' }, root);
  const selCol = el('rect', { class: 'c-sel-col' }, gPlot);
  const gBand = el('g', null, gPlot);
  const gEdge = el('g', null, gPlot);
  const selBox = el('rect', { class: 'c-sel-box', rx: 1.5 }, gPlot);
  const gRefs = el('g', null, gPlot);
  const pUni = el('path', { class: 'c-uni' }, gPlot);
  const pFair = el('path', { class: 'c-fair' }, gPlot);
  const gFills = el('g', null, gPlot);
  const gMarks = el('g', null, root);
  const gAxis = el('g', null, root);
  const gCross = el('g', { class: 'c-cross' }, root);
  const crossLine = el('line', { class: 'c-cross-line' }, gCross);
  const gNow = el('g', { class: 'c-now' }, root);
  el('circle', { class: 'c-now-halo', r: 10 }, gNow);
  el('circle', { class: 'c-now-ping', r: 6 }, gNow);
  el('circle', { class: 'c-now-dot', r: 4.5 }, gNow);
  const pill = el('rect', { class: 'c-pill', rx: 7, x: 13, y: -12, height: 24 }, gNow);
  const pillText = el('text', { class: 'c-pill-text', x: 21, y: 0 }, gNow);

  const N = {
    hGrid: nodes(gGrid, 'line', 'c-gridline'),
    vGrid: nodes(gGrid, 'line', 'c-vline'),
    yLab: nodes(gAxis, 'text', 'c-ylabel'),
    xLab: nodes(gAxis, 'text', 'c-xlabel'),
    band: nodes(gBand, 'path'),
    edge: nodes(gEdge, 'path'),
    fill: nodes(gFills, 'circle', 'c-fill'),
    mLine: nodes(gMarks, 'line', 'c-mark-line'),
    mTitle: nodes(gMarks, 'text', 'c-mark-title'),
    mSub: nodes(gMarks, 'text', 'c-mark-sub'),
    cDot: nodes(gCross, 'circle', 'c-cross-dot'),
  };
  const refPaths = new Map();

  let W = 0;
  let H = 0;
  let yr = null;
  let dirty = true;
  let visible = true;
  let lastDraw = 0;
  let last = { series: null, pool: null, range: null, fills: null };
  let hover = null;
  let pillLabel = '';
  let tipKey = '';
  let tipVals = {};
  let captionAt = 0;

  new ResizeObserver(([entry]) => {
    W = Math.round(entry.contentRect.width);
    H = Math.round(entry.contentRect.height);
    root.setAttribute('viewBox', `0 0 ${W} ${H}`);
    dirty = true;
  }).observe(fig);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    dirty = true;
  }).observe(fig);
  document.fonts?.ready.then(() => { pillLabel = ''; dirty = true; });

  const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
  let pointerType = 'mouse';
  let hoverTx = null;
  const point = (e) => {
    const r = root.getBoundingClientRect();
    hover = { x: e.clientX - r.left, y: e.clientY - r.top };
    pointerType = e.pointerType || 'mouse';
    dirty = true;
  };
  const leave = () => { hover = null; dirty = true; };
  root.addEventListener('pointermove', point);
  root.addEventListener('pointerdown', point);
  root.addEventListener('pointerleave', leave);
  root.addEventListener('pointercancel', leave);
  // With a mouse, a click opens the transaction of the quote under the pointer.
  // Touch only shows the tooltip, so scrolling past the chart never opens a tab.
  root.addEventListener('click', () => {
    if (pointerType !== 'mouse' || !hoverTx) return;
    const url = ctx.links.tx(hoverTx);
    if (url) window.open(url, '_blank', 'noopener');
  });

  function buildTip(state) {
    const feeds = Object.entries(state.sources?.feeds || {});
    const rows = [
      ['band', 'Bid / ask', 'sw sw-band'],
      ['fair', 'Fair price', 'sw sw-fair'],
      ...feeds.map(([id, f]) => [`feed:${id}`, f.name || id, 'sw', ctx.feedColor(id)]),
      ...(ctx.cfg.uniswapLine ? [['uni', `${ctx.cfg.uniswapLine}, sell / buy $100`, 'sw sw-uni']] : []),
    ];
    tipVals = { time: h('time', { class: 'tip-time num' }) };
    const dl = h('dl', { class: 'tip-rows' });
    for (const [key, label, cls, color] of rows) {
      const sw = h('span', { class: cls, 'aria-hidden': 'true' });
      if (color) sw.style.setProperty('--c', color);
      tipVals[key] = h('dd', { class: 'num' });
      dl.append(h('div', { class: 'tip-row' }, [h('dt', {}, [sw, label]), tipVals[key]]));
    }
    tipVals.tx = h('dd', { class: 'num' });
    tipVals.txRow = h('div', { class: 'tip-row tip-tx' }, [h('dt', {}, 'Quote transaction'), tipVals.tx]);
    tipVals.hint = h('p', { class: 'tip-hint' });
    tip.replaceChildren(tipVals.time, dl, tipVals.txRow, tipVals.hint);
  }

  function showTip(p, x, state, dec, write) {
    const key = Object.keys(state.sources?.feeds || {}).join('|');
    if (key !== tipKey) { buildTip(state); tipKey = key; }
    text(tipVals.time, `${hms(p.t)} ${ZONE}`);
    text(tipVals.band, isNum(p.bid) && isNum(p.ask) ? `${price(p.bid, dec)} / ${price(p.ask, dec)}` : 'No quote');
    text(tipVals.fair, price(fairOf(p), dec));
    for (const id of Object.keys(state.sources?.feeds || {})) text(tipVals[`feed:${id}`], price(p.refs?.[id], dec));
    if (tipVals.uni) text(tipVals.uni, p.uniswap ? `${price(p.uniswap.sell, dec)} / ${price(p.uniswap.buy, dec)}` : '–');
    show(tipVals.txRow, Boolean(write));
    text(tipVals.tx, write ? shortHash(write.tx) : '');
    const canOpen = Boolean(write) && finePointer.matches && Boolean(ctx.links.tx(write.tx));
    show(tipVals.hint, canOpen);
    if (canOpen) text(tipVals.hint, `${isNum(write.block) ? `Block ${int(write.block)}. ` : ''}Click to open it in ${ctx.links.explorer}`);
    tip.hidden = false;
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let left = x + 18;
    if (left + tw > W) left = x - 18 - tw;
    const top = Math.min(Math.max(0, hover.y - th / 2), Math.max(0, H - th));
    tip.style.transform = `translate(${Math.round(Math.max(0, left))}px, ${Math.round(top)}px)`;
  }

  function labelFor(run, state, pool, ta, tb, openEnd) {
    if (run.mode === 'stale') return ['Stale quote', openEnd && pool.status === 'stale' ? pool.note || '' : ''];
    const lastPt = run.pts[run.pts.length - 1];
    const spread = isNum(lastPt.bid) && isNum(lastPt.ask) ? Math.round(((lastPt.ask - lastPt.bid) / ((lastPt.ask + lastPt.bid) / 2)) * 1e4) : null;
    const width = spread == null ? '' : `${spread} bps`;
    const win = Object.values(state.agent?.windows || {}).find((w) =>
      (w.pool == null || w.pool === pool.id || w.pool === pool.symbol) && w.from <= tb && w.to >= ta && (w.state === 'active' || w.state === 'done'));
    if (win) return [`Agent window, ${width}`, win.title];
    const ev = (state.events || []).find((e) =>
      (e.pool === pool.id || e.pool === pool.symbol) && e.kind === 'widen' && e.t >= ta - 5e3 && e.t <= tb + 120e3);
    if (ev) return [`Agent widened to ${width}`, ev.reason || ''];
    return [`Wide, ${width}`, openEnd ? pool.note || '' : ''];
  }

  function draw(now, state, snap) {
    const pool = state.pools[ctx.ui.pool];
    const series = (pool && state.series[ctx.ui.pool]) || [];
    const narrow = W < 560;
    const padR = narrow ? 80 : 100;
    const y0 = 12;
    const y1 = H - 28;
    const pw = Math.max(10, W - padR);
    const ph = Math.max(10, y1 - y0);
    const span = ctx.ui.range * 1000;
    const t1 = now;
    const t0 = t1 - span;
    set(clip, { width: pw + 2, height: H });

    let i0 = lowerBound(series, t0);
    if (i0 > 0) i0 -= 1;
    let pts = series.slice(i0);
    const hasData = pts.length > 0 && pts[pts.length - 1].t >= t0;
    empty.hidden = hasData;
    root.style.visibility = hasData ? '' : 'hidden';
    if (!hasData) {
      tip.hidden = true;
      return;
    }
    const lastPt = pts[pts.length - 1];
    if (lastPt.t < t1) pts = pts.concat({ ...lastPt, t: t1 });

    // One point per time bucket keeps paths short and stable while time moves.
    const maxN = Math.max(80, Math.floor(pw / 1.6));
    if (pts.length > maxN * 1.2) {
      const bucket = span / maxN;
      const out = [];
      let lastB = null;
      for (const p of pts) {
        const k = Math.floor(p.t / bucket);
        if (k === lastB) out[out.length - 1] = p;
        else { out.push(p); lastB = k; }
      }
      pts = out;
    }

    // eased y range so the chart doesn't jump
    let lo = Infinity;
    let hi = -Infinity;
    const take = (v) => { if (isNum(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } };
    for (const p of pts) {
      if (p.t < t0) continue;
      take(p.bid); take(p.ask); take(p.fair); take(p.uni);
      if (p.refs) for (const k in p.refs) take(p.refs[k]);
    }
    if (!Number.isFinite(lo)) { lo = (pool.mid ?? 1) * 0.999; hi = (pool.mid ?? 1) * 1.001; }
    const mid = (lo + hi) / 2;
    const spanV = Math.max(hi - lo, Math.abs(mid) * 0.0012, 1e-9);
    const padV = spanV * 0.5;  // band takes about half the height
    const target = [mid - spanV / 2 - padV, mid + spanV / 2 + padV];
    if (!yr || snap || ctx.ui.reducedMotion) yr = target;
    else yr = [yr[0] + (target[0] - yr[0]) * 0.14, yr[1] + (target[1] - yr[1]) * 0.14];
    const X = (t) => ((t - t0) / span) * pw;
    const Y = (v) => y0 + ((yr[1] - v) / (yr[1] - yr[0])) * ph;
    const dec = pool.decimals ?? 2;

    // Grid and axes
    N.hGrid.begin(); N.yLab.begin();
    const step = niceStep(yr[1] - yr[0], Math.max(3, Math.round(ph / 48)));  // a price label about every 48 px
    const yDec = Math.max(dec, Math.min(6, -Math.floor(Math.log10(step) + 1e-9)));
    for (let k = Math.ceil(yr[0] / step); k * step <= yr[1]; k++) {
      const y = Y(k * step);
      if (y < y0 + 14 || y > y1 - 4) continue;
      set(N.hGrid.next(), { x1: 0, x2: fx(pw), y1: fx(y), y2: fx(y) });
      const label = N.yLab.next();
      set(label, { x: 6, y: fx(y - 6) });
      text(label, price(k * step, yDec));
    }
    N.hGrid.end(); N.yLab.end();

    N.vGrid.begin(); N.xLab.begin();
    const tStep = TIME_STEPS.find((s) => s >= span / (narrow ? 3 : 6)) ?? TIME_STEPS[TIME_STEPS.length - 1];
    for (let t = Math.ceil(t0 / tStep) * tStep; t < t1; t += tStep) {
      const x = X(t);
      if (x < 34 || x > pw - 34) continue;
      set(N.vGrid.next(), { x1: fx(x), x2: fx(x), y1: y0, y2: y1 });
      const label = N.xLab.next();
      set(label, { x: fx(x), y: H - 8 });
      text(label, tStep < 60e3 ? hms(t) : hm(t));
    }
    N.vGrid.end(); N.xLab.end();

    // Quote band, split into runs of the same mode. A quote holds until the next transaction
    // replaces it, so each run reaches the first point of the next one.
    const runs = [];
    let run = null;
    for (const p of pts) {
      const mode = modeOf(p);
      if (!run || run.mode !== mode) {
        if (run && run.mode !== 'off') run.pts.push({ ...run.pts[run.pts.length - 1], t: p.t });
        run = { mode, pts: [] };
        runs.push(run);
      }
      run.pts.push(p);
    }
    N.band.begin(); N.edge.begin();
    for (const r of runs) {
      if (r.mode === 'off' || r.pts.length < 2) continue;
      // Only the points where the quote changed, then the end of the run.
      const steps = [r.pts[0]];
      for (let i = 1; i < r.pts.length - 1; i++) {
        const prevStep = steps[steps.length - 1];
        if (r.pts[i].bid !== prevStep.bid || r.pts[i].ask !== prevStep.ask) steps.push(r.pts[i]);
      }
      const xEnd = fx(X(r.pts[r.pts.length - 1].t));
      let up = `M${fx(X(steps[0].t))} ${fx(Y(steps[0].ask))}`;
      let down = `M${fx(X(steps[0].t))} ${fx(Y(steps[0].bid))}`;
      for (let k = 1; k < steps.length; k++) {
        const x = fx(X(steps[k].t));
        up += `H${x}V${fx(Y(steps[k].ask))}`;
        down += `H${x}V${fx(Y(steps[k].bid))}`;
      }
      up += `H${xEnd}`;
      down += `H${xEnd}`;
      let back = `L${xEnd} ${fx(Y(steps[steps.length - 1].bid))}`;
      for (let k = steps.length - 1; k >= 1; k--) back += `H${fx(X(steps[k].t))}V${fx(Y(steps[k - 1].bid))}`;
      back += `H${fx(X(steps[0].t))}`;
      set(N.band.next(), { class: `c-band c-band-${r.mode}`, d: `${up}${back}Z` });
      set(N.edge.next(), { class: `c-edge c-edge-${r.mode}${ctx.cfg.bidOnly?.includes(pool.symbol) ? ' c-edge-noinv' : ''}`, d: up });
      set(N.edge.next(), { class: `c-edge c-edge-${r.mode}`, d: down });
    }
    N.band.end(); N.edge.end();

    // Reference feeds, Uniswap pool price, fair price
    const feedIds = Object.keys(state.sources?.feeds || {});
    for (const id of feedIds) {
      let path = refPaths.get(id);
      if (!path) {
        path = el('path', { class: 'c-ref' }, gRefs);
        path.style.stroke = ctx.feedColor(id);
        refPaths.set(id, path);
      }
      set(path, { d: linePath(pts, (p) => p.refs?.[id], X, Y) });
    }
    for (const [id, path] of refPaths) if (!feedIds.includes(id)) { path.remove(); refPaths.delete(id); }
    set(pUni, { d: linePath(pts, (p) => p.uni, X, Y) });
    set(pFair, { d: linePath(pts, fairOf, X, Y) });

    // Fills on the Uniswap pool
    N.fill.begin();
    let count = 0;
    for (const f of state.fills || []) {
      if (f.t < t0 || count > 80) break;
      if ((f.pool !== pool.id && f.pool !== pool.symbol) || f.t > t1 || !isNum(f.price)) continue;
      set(N.fill.next(), { cx: fx(X(f.t)), cy: fx(Y(f.price)), r: 3.5 });
      count++;
    }
    N.fill.end();

    // Labels for wide and stale stretches
    N.mLine.begin(); N.mTitle.begin(); N.mSub.begin();
    const flagged = runs.filter((r) => (r.mode === 'wide' || r.mode === 'stale') && r.pts.length > 1).slice(-2);
    for (const r of flagged) {
      const ta = r.pts[0].t;
      const tb = r.pts[r.pts.length - 1].t;
      const xa = X(ta);
      const xb = X(tb);
      const openEnd = tb >= t1 - 1;
      if (xa > 2) set(N.mLine.next(), { x1: fx(xa), x2: fx(xa), y1: y0, y2: y1, 'data-mode': r.mode });
      if (!openEnd && xb < pw - 2) set(N.mLine.next(), { x1: fx(xb), x2: fx(xb), y1: y0, y2: y1, 'data-mode': r.mode });
      if (xb - Math.max(xa, 0) < 40) continue;
      const lx = xa > 2 ? xa + 9 : 84;
      const [title, sub] = labelFor(r, state, pool, ta, tb, openEnd);
      const tNode = N.mTitle.next();
      set(tNode, { x: fx(lx), y: y0 + 17, 'data-mode': r.mode });
      text(tNode, title);
      if (sub) {
        const sNode = N.mSub.next();
        set(sNode, { x: fx(lx), y: y0 + 34 });
        text(sNode, sub);
      }
    }
    N.mLine.end(); N.mTitle.end(); N.mSub.end();

    // now marker at the live fair price
    const live = isNum(pool.bid) && isNum(pool.ask);
    const v = isNum(pool.fair) ? pool.fair : live ? pool.mid : fairOf(lastPt) ?? pool.mid;
    const yNow = Math.min(y1, Math.max(y0, Y(v)));
    gNow.setAttribute('transform', `translate(${fx(pw)} ${fx(yNow)})`);
    gNow.classList.toggle('is-off', !live);
    const label = price(v, dec);
    if (label !== pillLabel) {
      pillText.textContent = label;
      pillLabel = label;
      pill.setAttribute('width', fx(pillText.getComputedTextLength() + 16));
    }

    // Crosshair and tooltip. The quote under the pointer gets outlined from the transaction
    // that set it to the one that replaced it.
    let selected = false;
    hoverTx = null;
    if (hover && hover.x >= 0 && hover.x <= pw && hover.y >= 0 && hover.y <= H) {
      const t = t0 + (hover.x / pw) * span;
      let i = Math.min(pts.length - 1, lowerBound(pts, t));
      if (i > 0 && Math.abs(pts[i - 1].t - t) < Math.abs(pts[i].t - t)) i--;
      const p = pts[i];
      const x = X(p.t);
      gCross.style.display = '';
      set(crossLine, { x1: fx(x), x2: fx(x), y1: y0, y2: y1 });
      N.cDot.begin();
      for (const val of [p.ask, p.bid, fairOf(p)]) if (isNum(val)) set(N.cDot.next(), { cx: fx(x), cy: fx(Y(val)), r: 3.5 });
      N.cDot.end();
      const { write, next } = writeAt(state.writes, pool.id, p.t);
      hoverTx = write?.tx ?? null;
      if (write && modeOf(p) !== 'off') {
        const xa = Math.max(-2, X(write.t));
        const xb = Math.min(pw, next ? X(next.t) : X(t1));
        const top = Y(p.ask);
        const w = Math.max(2, xb - xa);
        set(selCol, { x: fx(xa), y: y0, width: fx(w), height: fx(ph) });
        set(selBox, { x: fx(xa), y: fx(top), width: fx(w), height: fx(Math.max(2, Y(p.bid) - top)) });
        selected = true;
      }
      showTip(p, x, state, dec, write);
    } else {
      gCross.style.display = 'none';
      tip.hidden = true;
    }
    selCol.style.display = selected ? '' : 'none';
    selBox.style.display = selected ? '' : 'none';
    root.classList.toggle('is-pickable', Boolean(hoverTx) && pointerType === 'mouse');

    if (now - captionAt > 5000 || snap) {
      captionAt = now;
      text(caption, `${pool.symbol} / ${pool.quote || 'USDG'} over the last ${rangeWords(ctx.ui.range)}. ${
        live ? `Bid ${price(pool.bid, dec)}, ask ${price(pool.ask, dec)}.` : 'Quotes are pulled.'}`);
    }
  }

  return {
    frame(now, state) {
      if (!visible || !W || !H) return;
      const series = state.series[ctx.ui.pool];
      const snap = ctx.ui.pool !== last.pool || ctx.ui.range !== last.range;
      const changed = snap || series !== last.series || state.fills !== last.fills || state.pools !== last.pools || state.writes !== last.writes;
      const due = !ctx.ui.reducedMotion && now - lastDraw >= 33;
      if (!dirty && !changed && !due) return;
      lastDraw = now;
      dirty = false;
      last = { series, pool: ctx.ui.pool, range: ctx.ui.range, fills: state.fills, pools: state.pools, writes: state.writes };
      draw(now, state, snap);
    },
  };
}
