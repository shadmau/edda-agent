// How each state looks. Shape and tone together, so nothing relies on color alone.
import { attr, h } from './dom.js';

export const POOL_STATUS = {
  quoting: { label: 'Quoting', tone: 'teal', shape: 'dot' },
  wide: { label: 'Wide', tone: 'amber', shape: 'ring' },
  stale: { label: 'Stale', tone: 'grey', shape: 'dash' },
  halted: { label: 'Halted', tone: 'red', shape: 'square' },
  paused: { label: 'Paused', tone: 'red', shape: 'square' },
};
export const poolStatus = (s) => POOL_STATUS[s] || { label: s ? String(s) : 'Unknown', tone: 'grey', shape: 'dash' };

export const FEED_STATUS = {
  live: { label: 'Live', tone: 'teal', shape: 'dot', pulse: true },
  delayed: { label: 'Delayed', tone: 'amber', shape: 'ring' },
  down: { label: 'Down', tone: 'red', shape: 'square' },
};
export const AGREEMENT = {
  ok: { label: 'In agreement', tone: 'teal', shape: 'dot' },
  diverging: { label: 'Diverging', tone: 'red', shape: 'square' },
};

export const EVENT_MARK = {
  window: { tone: 'amber', shape: 'ring' },
  widen: { tone: 'amber', shape: 'dot' },
  pull: { tone: 'red', shape: 'square' },
  stale: { tone: 'grey', shape: 'dash' },
  restart: { tone: 'ink', shape: 'dot' },
  resume: { tone: 'teal', shape: 'dot' },
  operator: { tone: 'ink', shape: 'ring' },
  info: { tone: 'grey', shape: 'dot' },
};

export const WINDOW_STATE = {
  active: 'Active now',
  approved: 'Approved',
  pending: 'Needs approval',
  rejected: 'Rejected',
  done: 'Ended',
};

export const mark = (info) => h('span', { class: 'mark', 'aria-hidden': 'true', 'data-tone': info.tone, 'data-shape': info.shape });

export function setMark(el, info) {
  attr(el, 'data-tone', info.tone);
  attr(el, 'data-shape', info.shape);
  el.classList.toggle('is-pulse', Boolean(info.pulse));
}

/** Pools in slot order. */
export const orderedPools = (state) =>
  Object.values(state.pools || {}).sort((a, b) => (a.slot ?? 99) - (b.slot ?? 99) || String(a.id).localeCompare(String(b.id)));
