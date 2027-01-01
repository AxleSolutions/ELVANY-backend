import { supabase, isSupabaseReady } from '../config/supabase.js';

// Admin access is decided by the database table public.admin_users (see the frontend
// migration supabase/migrations/20270102_admin_security.sql). It is looked up with the
// server's service key, so it cannot be spoofed from a browser. user_metadata is NEVER
// trusted for roles: any signed-in user can edit their own user_metadata.

const ADMIN_CACHE_TTL_MS = 30 * 1000;
const adminCache = new Map(); // userId -> { isAdmin, expires }

/** Forget cached admin status so an add/remove takes effect immediately. */
export function clearAdminCache(userId) {
  if (userId) adminCache.delete(userId);
  else adminCache.clear();
}

async function lookupIsAdmin(userId) {
  const cached = adminCache.get(userId);
  if (cached && cached.expires > Date.now()) return cached.isAdmin;

  // Fail closed: any error means "not an admin".
  let isAdmin = false;
  try {
    const { data, error } = await supabase
      .from('admin_users')
      .select('user_id')
      .eq('user_id', userId)
      .maybeSingle();
    isAdmin = !error && Boolean(data?.user_id);
  } catch {
    isAdmin = false;
  }

  adminCache.set(userId, { isAdmin, expires: Date.now() + ADMIN_CACHE_TTL_MS });
  return isAdmin;
}

async function resolveUser(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token || !isSupabaseReady || !supabase) return null;

  try {
    const { data: { user }, error } = await supabase.auth.getUser(token);
    if (error || !user) return null;
    return user;
  } catch {
    return null;
  }
}

/**
 * Optional auth: never rejects. Sets req.user (or null) and req.isAdmin (boolean).
 * Use on public routes that behave differently for admins.
 */
export async function attachUser(req, res, next) {
  req.user = null;
  req.isAdmin = false;
  const user = await resolveUser(req);
  if (user) {
    req.user = user;
    req.isAdmin = await lookupIsAdmin(user.id);
  }
  next();
}

/**
 * Require a valid Supabase session.
 */
export async function requireAuth(req, res, next) {
  const user = await resolveUser(req);
  if (!user) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required. Please sign in again.'
    });
  }
  req.user = user;
  next();
}

/**
 * Require an administrator listed in public.admin_users.
 */
export async function requireAdmin(req, res, next) {
  const user = req.user || await resolveUser(req);
  if (!user) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required. Please sign in again.'
    });
  }

  const isAdmin = await lookupIsAdmin(user.id);
  if (!isAdmin) {
    return res.status(403).json({
      success: false,
      message: 'Access denied: Atelier administrator authorization required.'
    });
  }

  req.user = user;
  req.isAdmin = true;
  next();
}
