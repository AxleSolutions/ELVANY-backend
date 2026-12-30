import { supabase, isSupabaseReady } from '../config/supabase.js';

/**
 * Store configuration kept in the `store_config` table (see create_store_config.sql).
 *
 * To add a new setting: add one entry to SETTINGS_SCHEMA below (and, for the admin UI,
 * the matching field in the frontend's STORE_CONFIG_FIELDS). No table change is needed.
 */
export const SETTINGS_SCHEMA = {
  standardDeliveryFeeLKR: { type: 'integer', min: 0, max: 1_000_000, default: 390 },
  freeDeliveryThresholdLKR: { type: 'integer', min: 0, max: 100_000_000, default: 8500 }
};

const TABLE = 'store_config';
const CACHE_TTL_MS = 30_000;

let cache = null; // { at, values }

export const getDefaults = () =>
  Object.fromEntries(Object.entries(SETTINGS_SCHEMA).map(([k, s]) => [k, s.default]));

function coerce(key, raw) {
  const def = SETTINGS_SCHEMA[key];
  if (!def) return undefined;
  if (def.type === 'integer') {
    const n = Number(raw);
    if (raw === '' || raw === null || !Number.isFinite(n) || !Number.isInteger(n)) return undefined;
    if (n < def.min || n > def.max) return undefined;
    return n;
  }
  return undefined;
}

/** All settings, DB values over defaults. Falls back to defaults if the DB is unreachable. */
export async function getStoreConfig({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cache.at < CACHE_TTL_MS) return { ...cache.values };

  const values = getDefaults();
  if (isSupabaseReady && supabase) {
    const { data, error } = await supabase.from(TABLE).select('key, value');
    if (error) {
      console.warn('getStoreConfig: using defaults (', error.message, ')');
    } else {
      for (const row of data || []) {
        const v = coerce(row.key, row.value);
        if (v !== undefined) values[row.key] = v;
      }
    }
  }
  cache = { at: Date.now(), values };
  return { ...values };
}

export class SettingsValidationError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

/** Validate and persist a partial update. Throws SettingsValidationError on bad input. */
export async function updateStoreConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SettingsValidationError('Settings payload must be an object.');
  }
  const rows = [];
  for (const [key, raw] of Object.entries(input)) {
    if (!SETTINGS_SCHEMA[key]) throw new SettingsValidationError(`Unknown setting "${key}".`);
    const v = coerce(key, raw);
    if (v === undefined) {
      const d = SETTINGS_SCHEMA[key];
      throw new SettingsValidationError(`"${key}" must be a whole number between ${d.min} and ${d.max}.`);
    }
    rows.push({ key, value: v, updated_at: new Date().toISOString() });
  }
  if (rows.length === 0) throw new SettingsValidationError('No settings provided.');
  if (!isSupabaseReady || !supabase) throw new Error('Database is not configured.');

  const { error } = await supabase.from(TABLE).upsert(rows, { onConflict: 'key' });
  if (error) throw new Error(`Could not save settings: ${error.message}. Has create_store_config.sql been run?`);

  cache = null;
  return getStoreConfig({ fresh: true });
}
