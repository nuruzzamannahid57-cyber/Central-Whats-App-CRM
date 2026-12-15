import { describe, it, expect } from 'vitest';
import { addOpenMs, isOpenAt, nextOpenStart, openMinutesBetween, zonedToUtc, localParts } from '../src/utils/businessHours.js';

const BH = {
  enabled: true,
  timezone: 'Asia/Dhaka', // UTC+6, no DST
  days: [0, 1, 2, 3, 4, 5, 6],
  start: '09:00',
  end: '18:00',
};

const WEEKDAY_BH = { ...BH, days: [1, 2, 3, 4, 5] }; // Mon–Fri

describe('businessHours helpers', () => {
  it('disabled business hours ⇒ plain addition', () => {
    const from = Date.UTC(2026, 11, 13, 22, 0); // Saturday 22:00 UTC
    expect(addOpenMs(from, 15 * 60_000, { enabled: false })).toBe(from + 15 * 60_000);
    expect(isOpenAt(from, { enabled: false })).toBe(true);
  });

  it('zonedToUtc/localParts round-trip (Dhaka = UTC+6)', () => {
    // 2026-12-14 09:00 Asia/Dhaka = 03:00 UTC
    const ts = zonedToUtc(2026, 12, 14, 9, 0, 'Asia/Dhaka');
    expect(new Date(ts).toISOString()).toBe('2026-12-14T03:00:00.000Z');
    const parts = localParts(ts, 'Asia/Dhaka');
    expect(parts.dateKey).toBe('2026-12-14');
    expect(parts.weekday).toBe(1); // Monday
  });

  it('isOpenAt: inside / outside the daily window', () => {
    const open = zonedToUtc(2026, 12, 14, 10, 0, 'Asia/Dhaka');
    const closed = zonedToUtc(2026, 12, 14, 20, 0, 'Asia/Dhaka');
    expect(isOpenAt(open, BH)).toBe(true);
    expect(isOpenAt(closed, BH)).toBe(false);
    expect(isOpenAt(zonedToUtc(2026, 12, 14, 9, 0, 'Asia/Dhaka'), BH)).toBe(true); // boundary: start inclusive
    expect(isOpenAt(zonedToUtc(2026, 12, 14, 18, 0, 'Asia/Dhaka'), BH)).toBe(false); // end exclusive
  });

  it('deadline crossing midnight-ish close pauses until next opening (same day)', () => {
    // 17:50 + 15 min ⇒ raw 18:05 (after close) ⇒ should land at 09:05 next day
    const from = zonedToUtc(2026, 12, 14, 17, 50, 'Asia/Dhaka');
    const deadline = addOpenMs(from, 15 * 60_000, BH);
    expect(new Date(deadline).toISOString()).toBe(new Date(zonedToUtc(2026, 12, 15, 9, 5, 'Asia/Dhaka')).toISOString());
  });

  it('deadline started after hours waits for the next opening', () => {
    const from = zonedToUtc(2026, 12, 14, 20, 0, 'Asia/Dhaka'); // 8 PM
    const deadline = addOpenMs(from, 15 * 60_000, BH);
    expect(new Date(deadline).toISOString()).toBe(new Date(zonedToUtc(2026, 12, 15, 9, 15, 'Asia/Dhaka')).toISOString());
  });

  it('weekends are skipped entirely', () => {
    // Saturday 17:00 + 60 min ⇒ Monday 10:00 (Sat+Sun closed, Mon opens 09:00)
    const sat = zonedToUtc(2026, 12, 12, 17, 0, 'Asia/Dhaka'); // 2026-12-12 is a Saturday
    expect(localParts(sat, 'Asia/Dhaka').weekday).toBe(6);
    const deadline = addOpenMs(sat, 60 * 60_000, WEEKDAY_BH);
    expect(new Date(deadline).toISOString()).toBe(new Date(zonedToUtc(2026, 12, 14, 10, 0, 'Asia/Dhaka')).toISOString());
  });

  it('holidays pause the timer like weekends', () => {
    const bh = { ...BH, holidays: ['2026-12-15'] };
    const from = zonedToUtc(2026, 12, 14, 17, 55, 'Asia/Dhaka'); // 5 min before close
    const deadline = addOpenMs(from, 15 * 60_000, bh);
    // 5 min consumed Mon, remaining 10 min on Wed (Tue is a holiday)
    expect(new Date(deadline).toISOString()).toBe(new Date(zonedToUtc(2026, 12, 16, 9, 10, 'Asia/Dhaka')).toISOString());
  });

  it('addOpenMs only counts open minutes (openMinutesBetween sanity)', () => {
    const from = zonedToUtc(2026, 12, 14, 8, 0, 'Asia/Dhaka'); // before open
    const to = zonedToUtc(2026, 12, 14, 20, 0, 'Asia/Dhaka'); // after close
    expect(openMinutesBetween(from, to, BH)).toBe(9 * 60); // 09:00–18:00
  });

  it('nextOpenStart returns now when already open', () => {
    const open = zonedToUtc(2026, 12, 14, 11, 0, 'Asia/Dhaka');
    expect(nextOpenStart(open, BH)).toBe(open);
  });
});
