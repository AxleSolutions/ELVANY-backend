import express from 'express';
import { supabase, isSupabaseReady } from '../config/supabase.js';
import { requireAdmin, clearAdminCache } from '../middlewares/authMiddleware.js';

const router = express.Router();

// Every route here is administrator-only.
router.use(requireAdmin);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function unavailable(res) {
  return res.status(503).json({ success: false, message: 'Database is not connected.' });
}

/** Find a Supabase Auth account by email (paged, so it works beyond the first 1000 users). */
async function findAuthUserByEmail(email) {
  const target = email.toLowerCase();
  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const users = data?.users || [];
    const hit = users.find((u) => (u.email || '').toLowerCase() === target);
    if (hit) return hit;
    if (users.length < 1000) break;
  }
  return null;
}

/**
 * GET /api/admins - everyone who can open the management portal.
 */
router.get('/', async (req, res) => {
  try {
    if (!isSupabaseReady || !supabase) return unavailable(res);
    const { data, error } = await supabase
      .from('admin_users')
      .select('user_id, email, created_at')
      .order('created_at', { ascending: true });
    if (error) throw error;

    const admins = (data || []).map((a) => ({
      userId: a.user_id,
      email: a.email,
      addedAt: a.created_at,
      isYou: a.user_id === req.user.id
    }));
    return res.status(200).json({ success: true, data: admins });
  } catch (err) {
    console.error('Admins GET error:', err);
    return res.status(500).json({ success: false, message: 'Could not load the admin list.' });
  }
});

/**
 * POST /api/admins  { email } - give an existing, verified account admin access.
 */
router.post('/', async (req, res) => {
  try {
    if (!isSupabaseReady || !supabase) return unavailable(res);

    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email) || email.length > 254) {
      return res.status(400).json({ success: false, message: 'Enter a valid email address.' });
    }

    const user = await findAuthUserByEmail(email);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'No account exists for that email yet. Ask them to sign in once at /elvanyadmin with Google, then add them again.'
      });
    }
    if (!user.email_confirmed_at) {
      return res.status(400).json({
        success: false,
        message: 'That account has not confirmed its email address yet, so it cannot be made an admin.'
      });
    }

    const { data: existing } = await supabase
      .from('admin_users')
      .select('user_id')
      .eq('user_id', user.id)
      .maybeSingle();
    if (existing) {
      return res.status(200).json({ success: true, alreadyAdmin: true, message: `${email} is already an admin.` });
    }

    const { error } = await supabase.from('admin_users').insert({ user_id: user.id, email: user.email });
    if (error) throw error;

    clearAdminCache(user.id);
    console.log(`[admins] ${req.user.email} added ${user.email}`);
    return res.status(201).json({ success: true, message: `${user.email} is now an admin.` });
  } catch (err) {
    console.error('Admins POST error:', err);
    return res.status(500).json({ success: false, message: 'Could not add the admin.' });
  }
});

/**
 * DELETE /api/admins/:userId - remove admin access.
 * You cannot remove yourself, and the last admin can never be removed.
 */
router.delete('/:userId', async (req, res) => {
  try {
    if (!isSupabaseReady || !supabase) return unavailable(res);

    const userId = String(req.params.userId || '');
    if (!UUID_RE.test(userId)) {
      return res.status(400).json({ success: false, message: 'Invalid admin ID.' });
    }
    if (userId === req.user.id) {
      return res.status(400).json({ success: false, message: 'You cannot remove your own admin access.' });
    }

    const { count } = await supabase.from('admin_users').select('user_id', { count: 'exact', head: true });
    if ((count || 0) <= 1) {
      return res.status(400).json({ success: false, message: 'The last admin cannot be removed.' });
    }

    const { data: removed, error } = await supabase
      .from('admin_users')
      .delete()
      .eq('user_id', userId)
      .select('email')
      .maybeSingle();
    if (error) throw error;
    if (!removed) {
      return res.status(404).json({ success: false, message: 'That admin was not found.' });
    }

    clearAdminCache(userId);
    console.log(`[admins] ${req.user.email} removed ${removed.email}`);
    return res.status(200).json({ success: true, message: `${removed.email} no longer has admin access.` });
  } catch (err) {
    console.error('Admins DELETE error:', err);
    return res.status(500).json({ success: false, message: 'Could not remove the admin.' });
  }
});

export default router;
