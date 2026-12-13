import { one, query } from '../db.js';

/** Defaults for all settings keys (Super Admin can override via PUT /api/settings). */
export const DEFAULTS = {
  routing_mode: 'round_robin', // round_robin | least_busy | manual
  default_team_id: null,
  sla_enabled: true,
  sla_l1_minutes: 15, // member missed → notify Admin
  sla_l2_minutes: 30, // admin missed → notify Super Admin (from admin notification time)
  business_hours: {
    enabled: false,
    timezone: 'Asia/Dhaka',
    days: [0, 1, 2, 3, 4, 5, 6],
    start: '09:00',
    end: '18:00',
  },
  holidays: [],
  notify_channels: ['inapp', 'push'], // inapp | push | email | telegram | whatsapp
};

export async function getSetting(key) {
  const row = await one(`SELECT value FROM settings WHERE key = $1`, [key]);
  return row ? row.value : DEFAULTS[key];
}

export async function getSettingsMap() {
  const res = await query(`SELECT key, value FROM settings`);
  const out = { ...DEFAULTS };
  for (const r of res.rows) out[r.key] = r.value;
  return out;
}

export async function setSetting(key, value, updatedBy = null) {
  await query(
    `INSERT INTO settings (key, value, updated_by, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_by = $3, updated_at = now()`,
    [key, JSON.stringify(value), updatedBy]
  );
}

export async function getSlaSettings() {
  const s = await getSettingsMap();
  return {
    enabled: s.sla_enabled !== false,
    l1Minutes: Number(s.sla_l1_minutes) || 15,
    l2Minutes: Number(s.sla_l2_minutes) || 30,
    businessHours: s.business_hours ?? DEFAULTS.business_hours,
    holidays: Array.isArray(s.holidays) ? s.holidays : [],
  };
}

/** Business-hours config including holidays folded in (SLA helpers take this shape). */
export function bhWithHolidays(settings) {
  return { ...(settings.businessHours || {}), holidays: settings.holidays || [] };
}
