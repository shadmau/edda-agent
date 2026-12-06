// Agent: planned windows on a timeline, restarts, and decisions with their sources and transactions.
import { $, attr, css, h, keyed, show, text } from './dom.js';
import { EVENT_MARK, mark, setMark, WINDOW_STATE } from './status.js';
import { linkable, setLink, setTxLink } from './links.js';
import { DAY_MS, day, dayWord, hm, startOfDay, ZONE } from '../format.js';

const SHOWN = 6;
const MAX_SHOWN = 30;
const DAYS_SHOWN = 7;  // the agent plans up to 7 days ahead (agent.ahead_days)
const HOURS = Array.from({ length: DAYS_SHOWN }, (_, d) => d * 24 + 12);

/** A window title that links to the first thing the agent read for it. */
function setTitleLink(a, w) {
  const src = linkable(w.sources, 1)[0];
  setLink(a, src?.url, w.pool ? w.title : `${w.title}, all pools`, src ? `Source: ${src.name}` : null);
}

export function createAgent(ctx) {
  const { b, links } = ctx;
  const tl = $('#timeline');
  const axis = $('#tl-axis');
  const bars = $('#tl-bars');
  const restarts = $('#tl-restarts');
  const labels = $('#tl-labels');
  const winList = $('#win-list');
  const pips = $('#restart-pips');
  const events = $('#events');
  let axisDay = null;
  let planAt = 0;
  let expanded = false;
  const seen = new Set();
  let firstEvents = true;

  b.moreEvents.addEventListener('click', () => {
    expanded = !expanded;
    renderEvents(ctx.store.get());
  });
  // "Agent" hides what the operator did, "All" shows it too
  let showAll = false;
  const filter = $('.feed-filter');
  filter.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    showAll = btn.dataset.filter === 'all';
    for (const x of filter.children) attr(x, 'aria-pressed', String(x === btn));
    renderEvents(ctx.store.get());
  });
  new ResizeObserver(() => layoutLabels()).observe(tl);

  const windowsOf = (state, start, end) =>
    Object.entries(state.agent?.windows || {})
      .map(([id, w]) => ({ id, ...w }))
      .filter((w) => w.to > start && w.from < end)
      .sort((a, z) => a.from - z.from);

  function scope(w) {
    return w.pool ? '' : 'all pools, ';
  }
  function when(w, now) {
    if (w.state === 'active') return `${scope(w)}wide until ${hm(w.to)}`;
    if (w.state === 'pending') return `${hm(w.from)} to ${hm(w.to)}, needs approval`;
    if (w.state === 'rejected') return `${hm(w.from)} to ${hm(w.to)}, rejected`;
    if (w.state === 'done') return `${scope(w)}ended ${hm(w.to)}`;
    return `${scope(w)}${hm(w.from)} to ${hm(w.to)}`;
  }

  function layoutLabels() {
    const width = tl.clientWidth;
    if (!width || labels.offsetParent === null) return;
    const rows = [-Infinity, -Infinity];
    let used = 1;
    for (const node of labels.children) {
      const w = node.offsetWidth;
      let x = (parseFloat(node.dataset.pct) / 100) * width;
      if (x + w > width) x = width - w;
      let row = rows.findIndex((right) => x >= right + 16);
      if (row < 0) row = 0;
      rows[row] = x + w;
      used = Math.max(used, row + 1);
      css(node, 'left', `${Math.round(x)}px`);
      css(node, 'top', `${56 + row * 42}px`);
    }
    css(tl, 'height', `${56 + used * 42}px`);
  }

  function renderPlan(state) {
    const now = ctx.store.now();
    planAt = now;
    const start = startOfDay(now);
    const end = start + DAYS_SHOWN * DAY_MS;
    const pct = (t) => (((t - start) / (end - start)) * 100).toFixed(3);

    if (start !== axisDay) {
      axisDay = start;
      axis.replaceChildren(
        ...Array.from({ length: DAYS_SHOWN }, (_, d) => h('span', { class: 'tl-day', style: `left:${((d / DAYS_SHOWN) * 100).toFixed(3)}%`, text: day(start + d * DAY_MS) })),
        ...HOURS.map((hr) => h('span', { class: 'tl-hour num', 'data-h': String(hr % 24), style: `left:${pct(start + hr * 36e5)}%`, text: `${String(hr % 24).padStart(2, '0')}:00` })),
      );
    }
    css(b.tlPast, 'width', `${pct(now)}%`);
    css(b.tlNow, 'left', `${pct(now)}%`);
    text(b.tlNowLabel, hm(now));

    const wins = windowsOf(state, start, end);
    keyed(bars, wins, (w) => w.id, () => h('span', { class: 'tl-bar' }), (node, w) => {
      const a = Math.max(start, w.from);
      const z = Math.min(end, w.to);
      css(node, 'left', `${pct(a)}%`);
      css(node, 'width', `${Math.max(0.4, pct(z) - pct(a)).toFixed(3)}%`);
      attr(node, 'data-state', w.state);
      attr(node, 'title', `${w.title}, ${hm(w.from)} to ${hm(w.to)} ${ZONE}, ${WINDOW_STATE[w.state] || w.state}`);
    });

    const rs = (state.agent?.restarts || []).filter((t) => t >= start && t < end);
    keyed(restarts, rs, (t) => t, () => h('span', { class: 'tl-restart' }), (node, t) => {
      css(node, 'left', `${pct(t)}%`);
      attr(node, 'title', `Bot restarted at ${hm(t)} ${ZONE}`);
    });

    keyed(labels, wins, (w) => w.id, () => h('div', { class: 'tl-label' }, [h('b', {}, [h('a')]), h('span')]), (node, w) => {
      node.dataset.pct = pct(Math.max(start, w.from));
      attr(node, 'data-state', w.state);
      const src = linkable(w.sources, 1)[0];
      setLink(node.firstChild.firstChild, src?.url, w.title, src ? `Source: ${src.name}` : null);
      text(node.lastChild, when(w, now));
    });
    layoutLabels();

    keyed(winList, wins, (w) => w.id,
      () => h('li', { class: 'win' }, [h('span', { class: 'win-sw', 'aria-hidden': 'true' }), h('span', { class: 'win-title' }, [h('a')]), h('span', { class: 'win-state' }), h('span', { class: 'win-when' })]),
      (node, w) => {
        const [sw, title, st, whenEl] = node.children;
        attr(sw, 'data-state', w.state);
        attr(node, 'data-state', w.state);
        setTitleLink(title.firstChild, w);
        text(st, WINDOW_STATE[w.state] || w.state);
        const days = dayWord(w.from, now);
        text(whenEl, `${days[0].toUpperCase()}${days.slice(1)} ${hm(w.from)} to ${hm(w.to)}${w.reason ? `. ${w.reason}` : ''}`);
      });

    const limit = Math.max(0, Math.min(12, state.settings?.restartLimit ?? 0));
    const used = (state.agent?.restarts || []).filter((t) => t >= start && t <= now).length;
    keyed(pips, Array.from({ length: Math.max(limit, used) }, (_, i) => i), (i) => i, () => h('span', { class: 'pip' }), (node, i) => {
      node.classList.toggle('is-used', i < used);
      node.classList.toggle('is-over', i >= limit);
    });
    attr(pips, 'aria-label', `${used} of ${limit} restarts used today`);
    text(b.restartCount, `${used} of ${limit}`);
  }

  function renderEvents(state) {
    // new since the last render, hidden ones included, so switching the filter makes nothing glow
    const fresh = new Set((state.events || []).filter((e) => !seen.has(e.id)).map((e) => e.id));
    for (const id of fresh) seen.add(id);
    const all = (state.events || []).filter((e) => showAll || e.who !== 'operator');
    const list = all.slice(0, expanded ? MAX_SHOWN : SHOWN);
    const now = ctx.store.now();
    keyed(events, list, (e) => e.id,
      () => h('li', { class: 'ev' }, [
        h('time', { class: 'ev-time num' }),
        h('span', { class: 'ev-rail', 'aria-hidden': 'true' }, [mark(EVENT_MARK.info)]),
        h('div', { class: 'ev-body' }, [
          h('div', { class: 'ev-head' }, [h('strong', { class: 'ev-title' }), h('span', { class: 'ev-who' })]),
          h('span', { class: 'ev-detail' }), h('span', { class: 'ev-refs' })]),
      ]),
      (node, e) => {
        const [time, rail, body] = node.children;
        const [head, detail, refs] = body.children;
        const [title, whoEl] = head.children;
        text(whoEl, e.who === 'agent' ? 'Agent' : e.who === 'operator' ? 'Operator' : '');
        attr(whoEl, 'data-who', e.who || null);
        show(whoEl, Boolean(e.who));
        const days = dayWord(e.t, now);
        text(time, days === 'today' ? hm(e.t) : `${days === 'yesterday' ? 'Yest.' : days} ${hm(e.t)}`);
        attr(time, 'datetime', new Date(e.t).toISOString());
        setMark(rail.firstChild, EVENT_MARK[e.kind] || EVENT_MARK.info);
        text(title, e.title);
        text(detail, e.detail || '');
        if (node._event !== e) {
          node._event = e;
          const items = linkable(e.sources).map((s) => {
            const a = h('a', { class: 'ref' });
            setLink(a, s.url, s.name, `Source: ${s.url}`);
            return a;
          });
          if (e.tx) {
            const a = h('a', { class: 'ref num ev-tx' });
            setTxLink(a, links, e.tx, `Open the transaction that carried this out in ${links.explorer}`);
            a.prepend('tx ');
            items.push(a);
          }
          refs.replaceChildren(...items);
          show(refs, items.length > 0);
        }
        if (fresh.has(e.id) && !firstEvents && !ctx.ui.reducedMotion) node.classList.add('is-new');
      });
    if (state.events?.length) firstEvents = false;
    const more = Math.min(all.length, MAX_SHOWN) - SHOWN;
    show(b.moreEvents, more > 0);
    text(b.moreEvents, expanded ? 'Show fewer' : `Show ${more} earlier decision${more === 1 ? '' : 's'}`);
    attr(b.moreEvents, 'aria-expanded', String(expanded));
  }

  return {
    render(state, prev) {
      if (!prev || state.agent !== prev.agent || state.settings !== prev.settings) renderPlan(state);
      if (!prev || state.events !== prev.events) renderEvents(state);
      text(b.activity, state.agent?.activity || '');
      show(b.activityWrap, Boolean(state.agent?.activity));
      const sources = state.agent?.sources || [];
      show(b.agentSources, sources.length > 0);
      keyed(b.agentSources, sources, (x) => x.id,
        () => h('a', { class: 'src-chip' }, [h('span', { class: 'src-dot', 'aria-hidden': 'true' }), h('span')]),
        (node, x) => {
          text(node.lastChild, x.name);
          for (const [k, v] of [['href', x.url], ['target', x.url ? '_blank' : null], ['rel', x.url ? 'noopener' : null]]) attr(node, k, v);
          attr(node, 'title', `${x.ok ? 'Read' : 'Not read'}${x.checked ? `, last read ${hm(x.checked)} ${ZONE}` : ''}`);
          attr(node, 'data-ok', x.ok ? 'true' : null);
        });
    },
    frame(now, state) {
      if (now - planAt > 15000) renderPlan(state);
    },
  };
}
