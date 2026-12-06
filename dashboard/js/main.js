// Entry point: data source, store, views, frame loop.
import { config, withUrlOverrides } from './config.js';
import { checkState, emptyState } from './contract.js';
import { createStore } from './store.js';
import { createBotSource } from './sources/bot.js';
import { binds } from './ui/dom.js';
import { orderedPools } from './ui/status.js';
import { createHeader } from './ui/header.js';
import { createPools } from './ui/pools.js';
import { createQuote } from './ui/quote.js';
import { createChart } from './ui/chart.js';
import { createHealth } from './ui/health.js';
import { createAgent } from './ui/agent.js';
import { createBook } from './ui/book.js';
import { createSettings } from './ui/settings.js';
import { createOnchain } from './ui/onchain.js';
import { createTabbar, createToaster } from './ui/chrome.js';
import { createLinks, installCopy } from './ui/links.js';

const cfg = withUrlOverrides(config);
const params = new URLSearchParams(location.search);
const store = createStore(emptyState(), { keepMs: (Math.max(...cfg.chartRanges) + 60) * 1000 });
const source = createBotSource(cfg);
const motion = matchMedia('(prefers-reduced-motion: reduce)');

/** UI-only state: what the viewer picked, not what the backend says. */
const ui = {
  pool: params.get('pool'),
  range: cfg.chartRange,
  connection: { state: 'connecting', url: null },
  reducedMotion: motion.matches,
  pendingApprovals: 0,
};
motion.addEventListener?.('change', (e) => { ui.reducedMotion = e.matches; });

const toast = createToaster();
installCopy(toast);
const feedColors = new Map();
const ctx = {
  cfg,
  store,
  source,
  ui,
  b: binds(),
  links: createLinks(cfg),
  toast,
  setUi,
  act,
  feedColor(id) {
    if (!feedColors.has(id)) {
      feedColors.set(id, cfg.feedColors[id] || cfg.fallbackFeedColors[feedColors.size % cfg.fallbackFeedColors.length]);
    }
    return feedColors.get(id);
  },
};

const views = [
  ['header', createHeader(ctx)],
  ['pools', createPools(ctx)],
  ['quote', createQuote(ctx)],
  ['chart', createChart(ctx)],
  ['health', createHealth(ctx)],
  ['agent', createAgent(ctx)],
  ['book', createBook(ctx)],
  ['settings', createSettings(ctx)],
  ['onchain', createOnchain(ctx)],
  ['tabbar', createTabbar(ctx)],
];

// a broken view shouldn't take down the page or spam the console
const failures = new Map();
function guard(name, fn) {
  try {
    fn();
  } catch (err) {
    const n = (failures.get(name) || 0) + 1;
    failures.set(name, n);
    if (n <= 3) console.error(`[edda] ${name} failed`, err);
  }
}

function ensurePool(state) {
  if (!state.ready || (ui.pool && state.pools[ui.pool])) return;
  const first = orderedPools(state)[0];
  ui.pool = first ? first.id : null;
}

function render(state, prev) {
  ensurePool(state);
  for (const [name, view] of views) if (view.render) guard(name, () => view.render(state, prev, ui));
}

/** Changes what the viewer looks at and redraws everything that depends on it. */
function setUi(patch) {
  Object.assign(ui, patch);
  if ('pool' in patch && ui.pool) {
    try {
      const url = new URL(location.href);
      url.searchParams.set('pool', ui.pool);
      history.replaceState(null, '', url);
    } catch {
      // Sandboxed previews do not allow it; the selection still works.
    }
  }
  render(store.get(), null);
}

/**
 * Sends an action to the data source.
 * options.busy: element(s) marked aria-busy while waiting; options.done: toast on success.
 */
async function act(name, args = {}, { busy, done } = {}) {
  const els = [].concat(busy || []).filter(Boolean);
  els.forEach((el) => el.setAttribute('aria-busy', 'true'));
  try {
    const extra = name === 'signIn' && typeof cfg.operatorAuth === 'function' ? await cfg.operatorAuth() : {};
    await source.act(name, { ...args, ...extra });
    if (done) toast(done);
    return true;
  } catch (err) {
    toast(err?.message || 'That did not work. Try again.', 'error');
    return false;
  } finally {
    els.forEach((el) => el.removeAttribute('aria-busy'));
  }
}

let checked = false;
store.subscribe((state, prev) => {
  if (state.ready && !checked) {
    checked = true;
    const problems = checkState(state);
    if (problems.length) console.warn('[edda] the first snapshot does not match the data contract:\n- ' + problems.join('\n- '));
  }
  render(state, prev);
});

function loop() {
  requestAnimationFrame(loop);
  const now = store.now();
  const state = store.get();
  for (const [name, view] of views) if (view.frame && (failures.get(name) || 0) < 3) guard(name, () => view.frame(now, state));
}

render(store.get(), null);
source.start(store.dispatch, (connection) => {
  ui.connection = { ...connection, url: connection.url ?? ui.connection.url };
  render(store.get(), null);
});
requestAnimationFrame(loop);

// for debugging in the console: edda.store.dispatch({ type: 'patch', patch: … })
window.edda = { store, source, ui, config: cfg };
