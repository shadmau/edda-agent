// Number and time formatting. Times are shown in the viewer's local time zone (ZONE), UTC only in tooltips.

export const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

const intFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const fixed = new Map();
const fixedFmt = (d) => {
  let f = fixed.get(d);
  if (!f) {
    f = new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
    fixed.set(d, f);
  }
  return f;
};

export const DASH = '–';
export const int = (n) => (isNum(n) ? intFmt.format(n) : DASH);
const compactFmt = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
/** 21.9B, 1.2M, 950 */
export const compact = (n) => (isNum(n) ? compactFmt.format(n) : DASH);
export const price = (n, decimals = 2) => (isNum(n) ? fixedFmt(decimals).format(n) : DASH);
const smallFmt = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 3 });
/** 1,250.5 and 12.0, but 0.0042 for small amounts (a stock token is worth hundreds of dollars) */
export const qty = (n) => (isNum(n) ? (n && Math.abs(n) < 1 ? smallFmt : fixedFmt(1)).format(n) : DASH);
export const bps = (n) => (isNum(n) ? `${Math.round(n)} bps` : DASH);

/** -$327.60, +$1,284.60 with sign: true */
export function usd(n, { sign = false } = {}) {
  if (!isNum(n)) return DASH;
  const body = fixedFmt(2).format(Math.abs(n));
  return `${n < 0 ? '−' : sign ? '+' : ''}$${body}`;
}

const two = (v) => String(v).padStart(2, '0');
export function hms(ms) {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
export function hm(ms) {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}
/** The viewer's time zone, short: "GMT+1", "EST", "UTC". */
export const ZONE = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(new Date())
  .find((x) => x.type === 'timeZoneName')?.value || '';
export const utcHms = (ms) => `${new Date(ms).toISOString().slice(11, 19)} UTC`;

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function day(ms) {
  const d = new Date(ms);
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export const DAY_MS = 864e5;
export function startOfDay(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "today", "tomorrow", "yesterday" or "Wed 9 Dec" */
export function dayWord(ms, now) {
  const diff = Math.round((startOfDay(ms) - startOfDay(now)) / DAY_MS);
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff === -1) return 'yesterday';
  return day(ms);
}

/** 2.4 below ten seconds, then whole seconds */
export function seconds(ms) {
  const s = ms / 1000;
  return s < 10 ? s.toFixed(1) : String(Math.round(s));
}

/** 29 s, 4 min, 1 h 37 min */
export function duration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

export const rangeLabel = (sec) => (sec < 60 ? `${sec} s` : `${Math.round(sec / 60)} min`);
export const rangeWords = (sec) => (sec < 60 ? `${sec} seconds` : sec === 60 ? 'minute' : `${Math.round(sec / 60)} minutes`);

/** 0x71C4…9E4f */
export const shortAddress = (a) => (typeof a === 'string' && a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a || '');
/** 0x3b9e…07aa, for transaction hashes and pool IDs */
export const shortHash = shortAddress;

/** 2 s ago, 4 min ago */
export function ago(ms) {
  if (!isNum(ms) || ms < 0) return '';
  return ms < 1500 ? 'just now' : `${duration(ms)} ago`;
}
