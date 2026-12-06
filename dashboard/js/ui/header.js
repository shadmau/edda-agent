// Header: connection state, chain and block, clock, Public/Operator switch.
import { attr, show, text } from './dom.js';
import { setLink } from './links.js';
import { hms, int, utcHms, ZONE } from '../format.js';

export function createHeader(ctx) {
  const { b } = ctx;
  const roleButtons = [...document.querySelectorAll('[data-role]')];

  for (const btn of roleButtons) {
    btn.addEventListener('click', () => {
      const want = btn.dataset.role;
      const current = ctx.store.get().viewer?.role || 'public';
      if (want === current || btn.getAttribute('aria-busy') === 'true') return;
      ctx.act(want === 'operator' ? 'signIn' : 'signOut', {}, {
        busy: btn,
        done: want === 'operator' ? 'Operator controls unlocked' : 'Back to the public view',
      });
    });
  }
  b.connRetry?.addEventListener('click', () => ctx.source.retryNow?.());

  function chip(state) {
    const c = ctx.ui.connection;
    if (c.state === 'live') return state.ready ? ['live', 'Live'] : ['connecting', 'Connecting'];
    if (c.state === 'offline') return ['offline', 'Offline'];
    return ['connecting', c.state === 'reconnecting' ? 'Reconnecting' : 'Connecting'];
  }

  return {
    render(state, prev) {
      const role = state.viewer?.role || 'public';
      for (const btn of roleButtons) attr(btn, 'aria-pressed', String(btn.dataset.role === role));

      const [chipState, chipText] = chip(state);
      attr(b.sourceChip, 'data-state', chipState);
      text(b.sourceChip, chipText);

      text(b.chain, state.meta?.chain || ctx.cfg.chainName);
      if (!prev || state.meta !== prev.meta) {
        const n = state.meta?.block;
        const known = Number.isFinite(n);
        show(b.block, known);
        if (known) setLink(b.block, ctx.links.block(n), `block ${int(n)}`, `Open block ${int(n)} in ${ctx.links.explorer}`);
      }

      const c = ctx.ui.connection;
      const banner = ctx.source.id === 'ws' && (c.state !== 'live' || !state.ready);
      show(b.conn, banner);
      attr(b.conn, 'data-state', c.state);
      show(b.connRetry, c.state === 'offline');
      if (banner && c.state !== 'offline') {
        text(b.connText, c.state === 'reconnecting' ? 'Reconnecting to the edda backend' : `Connecting to the edda backend at ${c.url || ''}`);
      }
    },

    frame(now) {
      text(b.clock, `${hms(now)} ${ZONE}`);
      b.clock.title = utcHms(now);
      const c = ctx.ui.connection;
      if (ctx.source.id === 'ws' && c.state === 'offline') {
        const wait = c.retryAt ? Math.max(0, Math.ceil((c.retryAt - Date.now()) / 1000)) : null;
        text(b.connText, wait == null
          ? `Live data is disconnected${c.error ? `: ${c.error}` : ''}.`
          : `Live data is disconnected. Reconnecting in ${wait} s.`);
      }
    },
  };
}
