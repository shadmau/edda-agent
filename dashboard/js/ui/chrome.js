// Toasts, and the tab bar that appears on phones.
import { $, attr, h, show, text } from './dom.js';

export function createToaster() {
  const box = $('#toasts');
  return (message, tone = 'info') => {
    const toast = h('div', { class: 'toast', 'data-tone': tone, text: message });
    box.append(toast);
    while (box.children.length > 3) box.firstElementChild.remove();
    setTimeout(() => {
      toast.classList.add('is-out');
      setTimeout(() => toast.remove(), 300);
    }, tone === 'error' ? 5200 : 2800);
  };
}

export function createTabbar(ctx) {
  const tabs = [...document.querySelectorAll('.tab')];
  const sections = tabs.map((t) => document.querySelector(t.getAttribute('href')));
  const setCurrent = (i) => tabs.forEach((t, j) => attr(t, 'aria-current', j === i ? 'true' : null));

  // The section that crosses a line at 40 % of the viewport is the current one.
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) setCurrent(sections.indexOf(entry.target));
    }
  }, { rootMargin: '-40% 0px -59% 0px' });
  sections.forEach((s) => s && io.observe(s));

  return {
    render() {
      const n = ctx.ui.pendingApprovals || 0;
      show(ctx.b.tabBadge, n > 0);
      text(ctx.b.tabBadge, String(n));
      attr(ctx.b.tabBadge, 'aria-label', n ? `${n} waiting for approval` : null);
    },
  };
}
