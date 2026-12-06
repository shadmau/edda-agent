// Links to the explorer, to Uniswap and to the price venues, plus copy buttons.
// Hrefs come from the templates in config.links, or from data that passed safeUrl(),
// so a backend can never put a javascript: link on the page.
import { attr, h, text } from './dom.js';
import { shortHash } from '../format.js';

// Colons stay readable, venues use them in market names such as xyz:NVDA.
const enc = (v) => encodeURIComponent(String(v)).replace(/%3A/gi, ':');

/** Fills {name} placeholders. Returns null when the template is empty or a value is missing. */
export function fillTemplate(template, values) {
  if (!template) return null;
  let missing = false;
  const url = template.replace(/\{(\w+)\}/g, (_, key) => {
    const v = values[key];
    if (v == null || v === '') missing = true;
    return missing ? '' : enc(v);
  });
  return missing ? null : url;
}

/** The URL if it is http or https, otherwise null. */
export function safeUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Sources with a name and an http(s) URL, at most a few. */
export const linkable = (sources, max = 4) =>
  (Array.isArray(sources) ? sources : [])
    .map((s) => ({ name: String(s?.name || '').trim(), url: safeUrl(s?.url) }))
    .filter((s) => s.name && s.url)
    .slice(0, max);

export function createLinks(cfg) {
  const t = cfg.links || {};
  return {
    explorer: t.explorerName || 'the explorer',
    tx: (tx) => fillTemplate(t.tx, { tx }),
    block: (block) => fillTemplate(t.block, { block }),
    address: (address) => fillTemplate(t.address, { address }),
    pool: (poolId) => fillTemplate(t.pool, { poolId }),
    hook: (address) => fillTemplate(t.hook, { address }),
    market: (feedId, market) => fillTemplate(t.markets?.[feedId], { market }),
  };
}

/** Points an <a> at an external page, or leaves plain text when there is no URL. */
export function setLink(a, url, label, title) {
  text(a, label);
  attr(a, 'href', url || null);
  attr(a, 'target', url ? '_blank' : null);
  attr(a, 'rel', url ? 'noopener' : null);
  attr(a, 'title', title || null);
}

/** A short hash that links to its transaction. */
export function setTxLink(a, links, tx, title) {
  setLink(a, tx ? links.tx(tx) : null, tx ? shortHash(tx) : '–', tx ? title || `Open the transaction in ${links.explorer}` : null);
}

export const copyButton = (what) =>
  h('button', { type: 'button', class: 'copy', 'data-copy-what': what, 'aria-label': `Copy the ${what}`, title: `Copy the ${what}` });

/** Sets what a copy button copies; hides it when there is nothing. */
export function setCopy(btn, value, what) {
  attr(btn, 'data-copy', value || null);
  if (what) {
    attr(btn, 'data-copy-what', what);
    attr(btn, 'aria-label', `Copy the ${what}`);
    attr(btn, 'title', `Copy the ${what}`);
  }
  btn.hidden = !value;
}

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    // file:// and older browsers have no async clipboard
    const area = h('textarea', { readonly: true, 'aria-hidden': 'true', style: 'position:fixed;top:0;left:0;opacity:0' });
    area.value = value;
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

/** One listener for every copy button on the page. */
export function installCopy(toast) {
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-copy]');
    if (!btn) return;
    const ok = await copyText(btn.dataset.copy);
    const what = btn.dataset.copyWhat || 'value';
    toast(ok ? `Copied the ${what}` : `Copying did not work. Select the ${what} and copy it by hand.`, ok ? 'info' : 'error');
    if (ok) {
      btn.classList.add('is-done');
      clearTimeout(btn._doneTimer);
      btn._doneTimer = setTimeout(() => btn.classList.remove('is-done'), 1400);
    }
  });
}
