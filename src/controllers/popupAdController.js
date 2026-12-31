import { supabase, isSupabaseReady } from '../config/supabase.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_FILE = path.join(__dirname, '../../data/popup_ad.json');

// Dedicated tables (see create_popup_ads.sql):
//   popup_ads          one row per popup; a unique index allows only one is_active row
//   popup_ad_settings  single row (id = 1) with the shared display frequency
const ADS_TABLE = 'popup_ads';
const SETTINGS_TABLE = 'popup_ad_settings';

const DEFAULT_TARGET = '/collection';
const DEFAULT_ALT = 'ELVANY Seasonal Advertisement';

const EMPTY_POPUP_AD = {
  enabled: false,
  imageUrl: '',
  targetUrl: DEFAULT_TARGET,
  altText: DEFAULT_ALT,
  showOncePerSession: true,
  popups: [],
  activePopupId: null
};

// Cloudinary public_id for an image in the popup folder, parsed from its delivery URL
function getCloudinaryPublicId(url) {
  const match = /res\.cloudinary\.com\/[^/]+\/image\/upload\/(?:v\d+\/)?(elvany\/popup_ads\/[^?#]+?)(?:\.[a-z0-9]+)?(?:[?#]|$)/i.exec(url || '');
  return match ? match[1] : null;
}

function sanitizePopups(list) {
  if (!Array.isArray(list)) return undefined;
  return list
    .filter((p) => p && typeof p.id === 'string' && p.id && typeof p.imageUrl === 'string' && p.imageUrl)
    .map((p) => ({
      id: p.id,
      imageUrl: p.imageUrl,
      targetUrl: p.targetUrl || DEFAULT_TARGET,
      altText: p.altText || DEFAULT_ALT,
      publicId: typeof p.publicId === 'string' && p.publicId ? p.publicId : getCloudinaryPublicId(p.imageUrl),
      createdAt: p.createdAt || new Date().toISOString()
    }));
}

const rowFromPopup = (p, isActive) => ({
  id: p.id,
  image_url: p.imageUrl,
  target_url: p.targetUrl,
  alt_text: p.altText,
  cloudinary_public_id: p.publicId,
  is_active: isActive,
  created_at: p.createdAt,
  updated_at: new Date().toISOString()
});

const popupFromRow = (row) => ({
  id: row.id,
  imageUrl: row.image_url,
  targetUrl: row.target_url || DEFAULT_TARGET,
  altText: row.alt_text || DEFAULT_ALT,
  publicId: row.cloudinary_public_id || getCloudinaryPublicId(row.image_url),
  createdAt: row.created_at
});

// The storefront reads the top-level fields, which always mirror the active popup
function buildResponse(popups, activePopupId, showOncePerSession) {
  const active = popups.find((p) => p.id === activePopupId) || null;
  return {
    enabled: Boolean(active),
    imageUrl: active?.imageUrl || '',
    targetUrl: active?.targetUrl || DEFAULT_TARGET,
    altText: active?.altText || DEFAULT_ALT,
    showOncePerSession,
    popups,
    activePopupId: active ? active.id : null,
    updatedAt: new Date().toISOString()
  };
}

function readLocalPopupAd() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      return { ...EMPTY_POPUP_AD, ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) };
    }
  } catch (err) {
    console.log('Local popup ad read note:', err);
  }
  return { ...EMPTY_POPUP_AD };
}

function writeLocalPopupAd(data) {
  try {
    const dir = path.dirname(DATA_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    console.log('Local popup ad write note:', err);
  }
}

// Makes the popup_ads table match the library exactly (adds, updates, deletes removed popups)
async function syncLibrary(library, activeId) {
  const { data: existing, error: readErr } = await supabase.from(ADS_TABLE).select('id');
  if (readErr) throw readErr;

  // 1. Save every inactive popup first: this also switches off the previously active one
  const inactive = library.filter((p) => p.id !== activeId).map((p) => rowFromPopup(p, false));
  if (inactive.length > 0) {
    const { error } = await supabase.from(ADS_TABLE).upsert(inactive, { onConflict: 'id' });
    if (error) throw error;
  }

  // 2. Delete popups that were removed in the admin page
  const keepIds = new Set(library.map((p) => p.id));
  const staleIds = (existing || []).map((r) => r.id).filter((id) => !keepIds.has(id));
  if (staleIds.length > 0) {
    const { error } = await supabase.from(ADS_TABLE).delete().in('id', staleIds);
    if (error) throw error;
  }

  // 3. Switch on the active popup (the unique index guarantees there is never more than one)
  const active = library.find((p) => p.id === activeId);
  if (active) {
    const { error } = await supabase.from(ADS_TABLE).upsert(rowFromPopup(active, true), { onConflict: 'id' });
    if (error) throw error;
  }
}

async function saveShowOncePerSession(value) {
  const { error } = await supabase
    .from(SETTINGS_TABLE)
    .upsert({ id: 1, show_once_per_session: value, updated_at: new Date().toISOString() }, { onConflict: 'id' });
  if (error) throw error;
}

/**
 * GET /api/popup-ad
 */
export async function getPopupAd(req, res, next) {
  try {
    if (isSupabaseReady && supabase) {
      try {
        const [adsRes, settingsRes] = await Promise.all([
          supabase.from(ADS_TABLE).select('*').order('created_at', { ascending: false }),
          supabase.from(SETTINGS_TABLE).select('*').eq('id', 1).maybeSingle()
        ]);
        if (adsRes.error) throw adsRes.error;

        const rows = adsRes.data || [];

        const showOncePerSession = settingsRes.data?.show_once_per_session ?? true;
        const popups = rows.map(popupFromRow);
        const activeId = rows.find((r) => r.is_active)?.id ?? null;

        const result = buildResponse(popups, activeId, showOncePerSession);
        return res.status(200).json({ success: true, data: result });
      } catch (sbErr) {
        console.log('Supabase popup ad query note (run create_popup_ads.sql if the table is missing):', sbErr?.message || sbErr);
        // Never serve a stale file when the database is configured: that could bring back deleted popups
        return res.status(503).json({ success: false, message: 'Popup advertisements are temporarily unavailable.' });
      }
    }

    // No database configured (local development): use the local file
    return res.status(200).json({ success: true, data: readLocalPopupAd() });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/popup-ad or POST /api/popup-ad
 * Body: { popups: [...], activePopupId, showOncePerSession }
 */
export async function updatePopupAd(req, res, next) {
  try {
    const { popups, activePopupId, showOncePerSession } = req.body;

    const library = sanitizePopups(popups);
    if (!library) {
      return res.status(400).json({
        success: false,
        message: 'A popups array is required. Reload the admin page to get the latest version.'
      });
    }

    const activeId = library.some((p) => p.id === activePopupId) ? activePopupId : null;
    const showOnce = showOncePerSession !== false;
    const result = buildResponse(library, activeId, showOnce);

    const warnings = [];
    if (!isSupabaseReady || !supabase) {
      // No database configured (local development): keep the popup in a local file instead
      writeLocalPopupAd(result);
    } else {
      try {
        await syncLibrary(library, activeId);
        await saveShowOncePerSession(showOnce);
      } catch (sbErr) {
        console.log('Supabase popup ad save note (run create_popup_ads.sql if the table is missing):', sbErr?.message || sbErr);
        warnings.push(sbErr?.message || String(sbErr));
      }
    }

    return res.status(warnings.length ? 500 : 200).json({
      success: warnings.length === 0,
      message: warnings.length
        ? 'Popup saved on the server only; the database update failed.'
        : 'Popup advertisement successfully updated.',
      warnings,
      data: result
    });
  } catch (err) {
    next(err);
  }
}
