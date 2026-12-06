// Small DOM helpers. Text from data always goes in through textContent, never innerHTML.

export const $ = (selector, root = document) => root.querySelector(selector);

/** Every [data-bind] element, by name. */
export function binds(root = document) {
  const out = {};
  for (const el of root.querySelectorAll('[data-bind]')) out[el.dataset.bind] = el;
  return out;
}

export function text(el, value) {
  if (!el) return;
  const s = value == null ? '' : String(value);
  if (el.textContent !== s) el.textContent = s;
}

export function attr(el, name, value) {
  if (!el) return;
  if (value == null || value === false) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
    return;
  }
  const s = value === true ? '' : String(value);
  if (el.getAttribute(name) !== s) el.setAttribute(name, s);
}

export function css(el, prop, value) {
  if (el && el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value);
}

export function show(el, visible) {
  if (el && el.hidden === Boolean(visible)) el.hidden = !visible;
}

/** h('button', { class: 'x', text: 'Go', 'aria-label': '…', onclick: fn }, [children]) */
export function h(tag, props = {}, children = []) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const child of [].concat(children)) if (child != null && child !== false) el.append(child);
  return el;
}

/**
 * Keeps a container's children in step with a list, reusing nodes by key, so focus,
 * hover and running animations survive updates.
 */
export function keyed(container, items, keyOf, create, update) {
  const old = new Map();
  for (const node of [...container.children]) old.set(node.dataset.key, node);
  let anchor = null;
  for (const item of items) {
    const key = String(keyOf(item));
    let node = old.get(key);
    if (node) old.delete(key);
    else {
      node = create(item);
      node.dataset.key = key;
    }
    update(node, item);
    const expected = anchor ? anchor.nextElementSibling : container.firstElementChild;
    if (node !== expected) container.insertBefore(node, expected);
    anchor = node;
  }
  for (const node of old.values()) node.remove();
}

/** Restarts a CSS animation by toggling a class. */
/** Flashes a price green or red when it changed since the last call (trading-board style). */
export function tick(el, value, motion = true) {
  const before = Number(el.dataset.v);
  el.dataset.v = value;
  if (!motion || !Number.isFinite(before) || !Number.isFinite(value) || before === value) return;
  el.dataset.dir = value > before ? 'up' : 'down';
  replay(el, 'is-tick');
}

export function replay(el, cls) {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}
