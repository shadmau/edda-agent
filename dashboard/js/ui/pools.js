// The strip of nine pools. A sweep runs along it with every heartbeat write,
// because one write refreshes all of them.
import { $, attr, h, keyed, replay, text } from './dom.js';
import { mark, orderedPools, poolStatus, setMark } from './status.js';
import { price } from '../format.js';

export function createPools(ctx) {
  const list = $('#pool-list');
  const strip = list.closest('.pools');
  let shownPool = null;

  list.addEventListener('click', (e) => {
    const btn = e.target.closest('.pool');
    if (btn) ctx.setUi({ pool: btn.dataset.key });
  });

  function create() {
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
    attr(node, 'aria-label', `${p.symbol}, ${price(p.mid, p.decimals)}, ${st.label}`);
    const [sym, px, label] = node.children;
    text(sym.firstChild, p.symbol);
    setMark(sym.lastChild, st);
    text(px, price(p.mid, p.decimals));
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
      if (!prev || state.pools !== prev.pools) keyed(list, orderedPools(state), (p) => p.id, create, update);
      if (ctx.ui.pool !== shownPool) {
        scrollToSelected(shownPool !== null);
        shownPool = ctx.ui.pool;
      }
      const w = state.heartbeat?.lastWriteAt;
      if (prev && w && w !== prev.heartbeat?.lastWriteAt && !ctx.ui.reducedMotion) replay(strip, 'is-beat');
    },
  };
}
