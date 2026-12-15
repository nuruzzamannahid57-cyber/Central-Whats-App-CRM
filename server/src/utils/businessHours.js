/**
 * Business-hours math for the SLA engine.
 *
 * Settings shape (settings.business_hours):
 * {
 *   enabled: false,
 *   timezone: 'Asia/Dhaka',
 *   days: [0,1,2,3,4,5,6],   // 0 = Sunday … 6 = Saturday (JS getDay convention)
 *   start: '09:00',          // local wall-clock time
 *   end: '18:00',
 * }
 * settings.holidays: ['2026-12-25', ...]  // local dates, no work that day
 *
 * `addOpenMs(from, ms, bh)` advances a deadline by `ms` of *open* time only,
 * skipping nights, weekends and holidays — i.e. timers pause outside hours.
 */

const MIN = 60_000;

function tzOffsetMs(ts, timeZone) {
  // Offset of `timeZone` at instant `ts`, in ms (local - UTC).
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const p = {};
  for (const part of dtf.formatToParts(new Date(ts))) p[part.type] = part.value;
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUtc - ts;
}

/** Convert a local wall-clock time in `timeZone` to a UTC epoch ms. */
export function zonedToUtc(y, m, d, hh, mm, timeZone) {
  const guess = Date.UTC(y, m - 1, d, hh, mm, 0, 0);
  const off1 = tzOffsetMs(guess, timeZone);
  let ts = guess - off1;
  const off2 = tzOffsetMs(ts, timeZone);
  if (off2 !== off1) ts = guess - off2;
  return ts;
}

/** Local calendar parts of an instant in `timeZone`. */
export function localParts(ts, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  });
  const p = {};
  for (const part of dtf.formatToParts(new Date(ts))) p[part.type] = part.value;
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    y: +p.year,
    m: +p.month,
    d: +p.day,
    weekday: weekdayMap[p.weekday],
    dateKey: `${p.year}-${p.month}-${p.day}`,
  };
}

function parseHm(hm) {
  const [h, m] = String(hm).split(':').map((n) => parseInt(n, 10));
  return { h: Number.isFinite(h) ? h : 0, m: Number.isFinite(m) ? m : 0 };
}

function normalize(bh) {
  if (!bh || bh.enabled === false) return null;
  const timezone = bh.timezone || 'UTC';
  const days = Array.isArray(bh.days) && bh.days.length ? bh.days.map(Number) : [0, 1, 2, 3, 4, 5, 6];
  const { h: sh, m: sm } = parseHm(bh.start || '09:00');
  const { h: eh, m: em } = parseHm(bh.end || '18:00');
  const holidays = new Set(Array.isArray(bh.holidays) ? bh.holidays : []);
  // A zero/negative length window means "always open that day".
  const endMinutes = eh * 60 + em;
  const startMinutes = sh * 60 + sm;
  const allDay = endMinutes <= startMinutes;
  return { timezone, days, sh, sm, eh, em, holidays, allDay };
}

/** Open window [start,end) for the local day containing `ts`, or null. */
export function windowForInstant(ts, cfg) {
  const parts = localParts(ts, cfg.timezone);
  if (!cfg.days.includes(parts.weekday)) return null;
  if (cfg.holidays.has(parts.dateKey)) return null;
  const start = zonedToUtc(parts.y, parts.m, parts.d, cfg.sh, cfg.sm, cfg.timezone);
  if (cfg.allDay) {
    // next local midnight
    const next = zonedToUtc(parts.y, parts.m, parts.d + 1, 0, 0, cfg.timezone);
    return { start, end: next };
  }
  const end = zonedToUtc(parts.y, parts.m, parts.d, cfg.eh, cfg.em, cfg.timezone);
  return { start, end };
}

/** Instant of the next local midnight strictly after `ts`. */
function nextLocalMidnight(ts, cfg) {
  const parts = localParts(ts, cfg.timezone);
  return zonedToUtc(parts.y, parts.m, parts.d + 1, 0, 0, cfg.timezone);
}

/** Is `ts` inside business hours? (bh disabled ⇒ always true) */
export function isOpenAt(ts, bh) {
  const cfg = normalize(bh);
  if (!cfg) return true;
  const win = windowForInstant(ts, cfg);
  if (!win) return false;
  return ts >= win.start && ts < win.end;
}

/** First open instant >= ts (or ts itself if open). */
export function nextOpenStart(ts, bh) {
  const cfg = normalize(bh);
  if (!cfg) return ts;
  let cursor = ts;
  for (let i = 0; i < 400; i++) {
    const win = windowForInstant(cursor, cfg);
    if (win && cursor >= win.start && cursor < win.end) return cursor;
    if (win && cursor < win.start) return win.start;
    cursor = nextLocalMidnight(cursor, cfg);
  }
  return cursor;
}

/**
 * Advance `from` by `ms` of open time. Returns the deadline instant.
 * With business hours disabled this is simply `from + ms`.
 */
export function addOpenMs(from, ms, bh) {
  const cfg = normalize(bh);
  if (!cfg) return from + ms;
  if (ms <= 0) return nextOpenStart(from, cfg ? bh : bh);

  let cursor = from;
  let remaining = ms;
  for (let i = 0; i < 800; i++) {
    const win = windowForInstant(cursor, cfg);
    if (!win) {
      cursor = nextLocalMidnight(cursor, cfg);
      continue;
    }
    if (cursor < win.start) cursor = win.start; // wait for opening
    if (cursor >= win.end) {
      cursor = nextLocalMidnight(cursor, cfg);
      continue;
    }
    const available = win.end - cursor;
    if (remaining <= available) return cursor + remaining;
    remaining -= available;
    cursor = win.end; // consumed the rest of today's window
  }
  return cursor;
}

/** Test helper: summarize open windows in a range (used in unit tests). */
export function openMinutesBetween(from, to, bh) {
  const cfg = normalize(bh);
  if (!cfg) return (to - from) / MIN;
  let cursor = from;
  let total = 0;
  while (cursor < to) {
    const win = windowForInstant(cursor, cfg);
    if (!win) {
      cursor = nextLocalMidnight(cursor, cfg);
      continue;
    }
    if (cursor < win.start) cursor = win.start;
    if (cursor >= win.end) {
      cursor = nextLocalMidnight(cursor, cfg);
      continue;
    }
    const end = Math.min(win.end, to);
    total += end - cursor;
    cursor = win.end;
  }
  return total / MIN;
}
