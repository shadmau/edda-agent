// The on-chain section at the end of the page: the hook, the quoting bot, Uniswap's
// PoolManager, and the Uniswap v4 PoolId of every pool, each with a link and a copy button.
import { $, h, keyed, show, text } from './dom.js';
import { copyButton, setCopy, setLink } from './links.js';
import { orderedPools } from './status.js';
import { shortAddress, shortHash } from '../format.js';

const ROLES = [
  { key: 'hook', label: 'edda hook', hint: 'Holds the quotes of every pool in one storage slot' },
  { key: 'bot', label: 'Quoting bot', hint: 'Sends every quote transaction' },
  { key: 'poolManager', label: 'Uniswap v4 PoolManager', hint: 'Runs the swaps' },
];

export function createOnchain(ctx) {
  const { b, links } = ctx;
  const contractList = $('#contract-list');
  const poolList = $('#pool-id-list');
  let poolSig = null;

  function renderContracts(state) {
    const items = ROLES.filter((r) => state.contracts?.[r.key]).map((r) => ({ ...r, address: state.contracts[r.key] }));
    keyed(contractList, items, (i) => i.key,
      (i) => h('div', { class: 'addr' }, [
        h('dt', {}, [h('span', { class: 'addr-label' }), h('span', { class: 'addr-hint' })]),
        h('dd', {}, [h('a', { class: 'ref num' }), copyButton(`${i.label} address`), h('a', { class: 'ref addr-alt' })]),
      ]),
      (node, i) => {
        const [dt, dd] = node.children;
        const [link, copy, alt] = dd.children;
        text(dt.firstChild, i.label);
        text(dt.lastChild, i.hint);
        setLink(link, links.address(i.address), shortAddress(i.address), `Open ${i.address} in ${links.explorer}`);
        setCopy(copy, i.address);
        const hookPage = i.key === 'hook' ? links.hook(i.address) : null;
        show(alt, Boolean(hookPage));
        if (hookPage) setLink(alt, hookPage, 'Hook page on Uniswap', 'Open the hook on Uniswap');
      });
  }

  function renderPools(state) {
    const pools = orderedPools(state).filter((p) => p.poolId);
    keyed(poolList, pools, (p) => p.id,
      () => h('li', { class: 'pid-row' }, [h('span', { class: 'pid-pair' }), h('a', { class: 'ref num' }), copyButton('pool ID')]),
      (node, p) => {
        const [pair, link, copy] = node.children;
        const name = `${p.symbol} / ${p.quote || 'USDG'}`;
        text(pair, name);
        setLink(link, links.pool(p.poolId), shortHash(p.poolId), `Open the ${name} pool on Uniswap`);
        setCopy(copy, p.poolId, `${p.symbol} pool ID`);
      });
  }

  return {
    render(state, prev) {
      text(b.footSub, `Contracts and pools on ${state.meta?.chain || ctx.cfg.chainName}`);
      if (!prev || state.contracts !== prev.contracts) renderContracts(state);
      const sig = orderedPools(state).map((p) => `${p.id}:${p.poolId || ''}:${p.quote || ''}`).join('|');
      if (sig !== poolSig) {
        poolSig = sig;
        renderPools(state);
      }
    },
  };
}
