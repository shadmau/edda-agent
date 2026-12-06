// P&L, inventory of the selected pool, latest fills with their transactions.
import { $, attr, css, h, keyed, show, text } from './dom.js';
import { setTxLink } from './links.js';
import { hms, int, isNum, price, qty, usd } from '../format.js';

const FILLS_SHOWN = 6;

export function createBook(ctx) {
  const { b, links } = ctx;
  const fills = $('#fills');

  return {
    render(state, prev) {
      const book = state.book || {};
      const pool = state.pools[ctx.ui.pool];

      if (!prev || book !== prev.book || state.pools !== prev.pools) {
        const pnl = book.pnl || {};
        text(b.pnl, usd(pnl.today, { sign: true }));
        attr(b.pnl, 'data-sign', isNum(pnl.today) && pnl.today < 0 ? 'neg' : 'pos');
        text(b.pnlNote, [isNum(pnl.spread) ? `Spread earned ${usd(pnl.spread)}` : null, isNum(pnl.drift) ? `inventory drift ${usd(pnl.drift)}` : null]
          .filter(Boolean).join(', '));

        const inv = pool ? book.inventory?.[ctx.ui.pool] : null;
        show(b.inv, Boolean(inv));
        if (inv) {
          text(b.invTitle, `Inventory, ${pool.symbol}`);
          text(b.invValue, isNum(inv.target) ? `${qty(inv.qty)} of ${qty(inv.target)} target` : qty(inv.qty));
          const dev = isNum(inv.target) && inv.target ? Math.max(-0.5, Math.min(0.5, (inv.qty - inv.target) / inv.target)) : 0;
          css(b.invFill, 'left', `${dev < 0 ? 50 + dev * 100 : 50}%`);
          css(b.invFill, 'width', `${Math.abs(dev) * 100}%`);
          text(b.invDev, isNum(inv.target) && inv.target ? `${dev >= 0 ? '+' : '−'}${Math.abs(((inv.qty - inv.target) / inv.target) * 100).toFixed(1)}% from target` : '');
        }
        show(b.cashRow, Boolean(book.cash));
        if (book.cash) text(b.cash, `${int(book.cash.amount)} ${book.cash.asset || ''}`.trim());
      }

      if (!prev || state.fills !== prev.fills || state.pools !== prev.pools) {
        const list = (state.fills || []).slice(0, FILLS_SHOWN);
        show(b.fillsEmpty, list.length === 0);
        keyed(fills, list, (f) => f.id,
          () => h('li', { class: 'fill' }, [
            h('span', { class: 'fill-time num' }),
            h('span', { class: 'fill-side' }),
            h('span', { class: 'fill-qty num' }),
            h('span', { class: 'fill-px num' }),
            h('a', { class: 'ref num fill-tx' }),
          ]),
          (node, f) => {
            const [time, side, amount, px, tx] = node.children;
            const p = state.pools[f.pool];
            text(time, hms(f.t));
            text(side, f.side === 'buy' ? 'Bought' : 'Sold');
            attr(side, 'data-side', f.side);
            text(amount, `${qty(f.qty)} ${p?.symbol || f.pool}`);
            text(px, price(f.price, p?.decimals));
            show(tx, Boolean(f.tx));
            setTxLink(tx, links, f.tx, `Open the swap in ${links.explorer}`);
          });
      }
    },
  };
}
