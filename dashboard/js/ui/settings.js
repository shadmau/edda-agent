// Operator settings. Locked for the public; every change goes through ctx.act(),
// which calls the data source and shows the result as a toast.
import { $, attr, css, h, keyed, show, text } from './dom.js';
import { linkable, setLink } from './links.js';
import { bps, dayWord, hm, shortAddress } from '../format.js';

const COMMIT_DELAY = 350;

export function createSettings(ctx) {
  const { b, cfg } = ctx;
  const fieldset = $('#controls');
  const sliders = { normal: $('#ctl-normal'), wide: $('#ctl-wide') };
  const outs = { normal: b.outNormal, wide: b.outWide };
  const keys = { normal: 'normalSpreadBps', wide: 'wideSpreadBps' };
  const limits = { normal: cfg.limits.normalSpreadBps, wide: cfg.limits.wideSpreadBps };
  const approvals = $('#approvals-list');
  const pauseSwitch = $('#pause-switch');
  const draft = { normal: null, wide: null };
  const timers = {};

  for (const which of ['normal', 'wide']) {
    const input = sliders[which];
    [input.min, input.max] = limits[which].map(String);
    input.addEventListener('input', () => {
      draft[which] = Number(input.value);
      paintSlider(which);
      clearTimeout(timers[which]);
    });
    input.addEventListener('change', () => {
      clearTimeout(timers[which]);
      timers[which] = setTimeout(() => commitSpread(which), COMMIT_DELAY);
    });
  }

  function paintSlider(which, settings = ctx.store.get().settings) {
    const input = sliders[which];
    const value = draft[which] ?? settings[keys[which]];
    if (draft[which] == null && Number(input.value) !== value) input.value = String(value);
    const [lo, hi] = limits[which];
    css(input, '--pct', `${(((value - lo) / (hi - lo)) * 100).toFixed(1)}%`);
    text(outs[which], bps(value));
    attr(input, 'aria-valuetext', bps(value));
  }

  async function commitSpread(which) {
    const value = draft[which];
    if (value == null) return;
    const s = ctx.store.get().settings;
    const card = sliders[which].closest('.card');
    if (value === s[keys[which]]) {
      draft[which] = null;
      paintSlider(which);
      return;
    }
    const normal = which === 'normal' ? value : s.normalSpreadBps;
    const wide = which === 'wide' ? value : s.wideSpreadBps;
    if (normal >= wide) {
      ctx.toast(`The normal spread must stay below the wide spread of ${wide} bps.`, 'error');
      draft[which] = null;
      paintSlider(which);
      return;
    }
    await ctx.act('setSpread', which === 'normal' ? { normalBps: value } : { wideBps: value }, {
      busy: card,
      done: `${which === 'normal' ? 'Normal' : 'Wide'} spread set to ${value} bps`,
    });
    draft[which] = null;
    paintSlider(which);
  }

  // The stepper answers at once and sends one action after the clicks stop.
  let limitDraft = null;
  let limitTimer = null;
  const paintLimit = (settings = ctx.store.get().settings) => {
    const value = limitDraft ?? settings.restartLimit;
    const [lo, hi] = cfg.limits.restartLimit;
    text(b.limitVal, String(value));
    $('#limit-dec').toggleAttribute('data-edge', value <= lo);
    $('#limit-inc').toggleAttribute('data-edge', value >= hi);
  };
  const stepLimit = (delta) => {
    const s = ctx.store.get().settings;
    const [lo, hi] = cfg.limits.restartLimit;
    limitDraft = Math.max(lo, Math.min(hi, (limitDraft ?? s.restartLimit) + delta));
    paintLimit();
    clearTimeout(limitTimer);
    limitTimer = setTimeout(async () => {
      const next = limitDraft;
      if (next !== ctx.store.get().settings.restartLimit) {
        await ctx.act('setRestartLimit', { limit: next }, { busy: $('#limit-card'), done: `Restart limit set to ${next} a day` });
      }
      if (limitDraft === next) limitDraft = null;
      paintLimit();
    }, COMMIT_DELAY + 100);
  };
  $('#limit-dec').addEventListener('click', () => stepLimit(-1));
  $('#limit-inc').addEventListener('click', () => stepLimit(1));

  approvals.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-decision]');
    if (!btn) return;
    const item = btn.closest('[data-key]');
    const decision = btn.dataset.decision;
    const title = item.querySelector('.appr-title').textContent;
    ctx.act('decideWindow', { id: item.dataset.key, decision }, {
      busy: item,
      done: decision === 'approve' ? `Approved the ${title} window` : `Rejected the ${title} window`,
    });
  });

  const confirmBox = b.pauseConfirm;
  pauseSwitch.addEventListener('click', () => {
    const paused = ctx.store.get().settings.paused;
    if (paused) {
      ctx.act('setPaused', { paused: false }, { busy: pauseSwitch.closest('.card'), done: 'Quoting resumed' });
      return;
    }
    const open = confirmBox.hidden;
    show(confirmBox, open);
    attr(pauseSwitch, 'aria-expanded', String(open));
    if (open) $('#pause-yes').focus();
  });
  $('#pause-yes').addEventListener('click', async () => {
    show(confirmBox, false);
    attr(pauseSwitch, 'aria-expanded', 'false');
    await ctx.act('setPaused', { paused: true }, { busy: pauseSwitch.closest('.card'), done: 'Quoting paused, all quotes pulled' });
    pauseSwitch.focus();
  });
  $('#pause-no').addEventListener('click', () => {
    show(confirmBox, false);
    attr(pauseSwitch, 'aria-expanded', 'false');
    pauseSwitch.focus();
  });

  return {
    render(state, prev) {
      const operator = state.viewer?.role === 'operator';
      if (fieldset.disabled === operator) fieldset.disabled = !operator;
      attr(b.lockNote, 'data-unlocked', operator ? 'true' : null);
      text(b.lockText, operator
        ? (state.viewer.address ? `Unlocked for operator wallet ${shortAddress(state.viewer.address)}` : 'Unlocked: changes reach the bot within seconds.')
        : 'Read-only in the public view. Switch to Operator to change them.');
      attr(b.lockShackle, 'd', operator ? 'M4 7V4.5a3 3 0 0 1 6 0' : 'M4 7V4.5a3 3 0 0 1 6 0V7');
      if (!operator) show(confirmBox, false);

      if (!prev || state.settings !== prev.settings || state.pools !== prev.pools) {
        paintSlider('normal', state.settings);
        paintSlider('wide', state.settings);
        paintLimit(state.settings);
        attr(pauseSwitch, 'aria-checked', String(Boolean(state.settings.paused)));
        text(b.pauseLabel, state.settings.paused ? 'Quoting is paused' : 'Pause quoting');
        const n = Object.keys(state.pools).length;
        text(b.pauseHint, state.settings.paused ? 'Switch off to quote again' : n === 1 ? 'Pulls the quote in one write' : `Pulls all ${n || 'the'} quotes in one write`);
      }

      if (!prev || state.agent !== prev.agent) {
        const now = ctx.store.now();
        const pending = Object.entries(state.agent?.windows || {})
          .map(([id, w]) => ({ id, ...w }))
          .filter((w) => w.state === 'pending')
          .sort((a, z) => a.from - z.from);
        show(b.apprEmpty, pending.length === 0);
        keyed(approvals, pending, (w) => w.id,
          () => h('li', { class: 'appr' }, [
            h('span', { class: 'appr-title' }),
            h('span', { class: 'appr-when' }),
            h('span', { class: 'appr-src' }),
            h('div', { class: 'appr-actions' }, [
              h('button', { type: 'button', class: 'btn btn-go', 'data-decision': 'approve', text: 'Approve window' }),
              h('button', { type: 'button', class: 'btn btn-ghost', 'data-decision': 'reject', text: 'Reject' }),
            ]),
          ]),
          (node, w) => {
            const [title, whenEl, src] = node.children;
            const days = dayWord(w.from, now);
            text(title, w.pool ? w.title : `${w.title}, all pools`);
            text(whenEl, `${days[0].toUpperCase()}${days.slice(1)} ${hm(w.from)} to ${hm(w.to)} UTC${w.reason ? `. ${w.reason}` : ''}`);
            const sources = linkable(w.sources);
            show(src, sources.length > 0);
            src.replaceChildren(...(sources.length ? ['Based on'] : []), ...sources.map((s) => {
              const a = h('a', { class: 'ref' });
              setLink(a, s.url, s.name, s.url);
              return a;
            }));
          });
        ctx.ui.pendingApprovals = pending.length;
      }
    },
  };
}
