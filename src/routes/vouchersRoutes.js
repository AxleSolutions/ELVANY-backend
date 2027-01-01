import express from 'express';
import { supabase, isSupabaseReady } from '../config/supabase.js';
import { requireAdmin } from '../middlewares/authMiddleware.js';
import {
  voucherFromPromo,
  loadAllVoucherPromos,
  validateVoucherRequest,
  redeemVoucherRequest
} from '../services/voucherService.js';

const router = express.Router();

const clientIp = (req) => req.ip || req.socket?.remoteAddress || 'unknown';

/**
 * POST /api/vouchers/validate   (public, rate limited per IP)
 * Body: { code, subtotal, email, items: [{ unitPrice, originalPrice, qty }] }
 * Answers valid / not valid. Never returns the voucher list or other customers' data.
 */
router.post('/validate', async (req, res) => {
  try {
    if (!isSupabaseReady || !supabase) {
      return res.status(503).json({ valid: false, error: 'Voucher service is unavailable right now.' });
    }
    const { code, subtotal, email, items } = req.body || {};
    const result = await validateVoucherRequest(
      { code, subtotal, email, items: Array.isArray(items) ? items.slice(0, 100) : [] },
      clientIp(req)
    );
    return res.status(200).json(result);
  } catch (err) {
    console.error('Vouchers validate error:', err);
    return res.status(500).json({ valid: false, error: 'Unable to validate voucher. Please try again.' });
  }
});

/**
 * POST /api/vouchers/redeem   (public)
 * Body: { code, orderId, email }
 * Records the voucher as used, but only for an existing order that actually used it.
 */
router.post('/redeem', async (req, res) => {
  try {
    if (!isSupabaseReady || !supabase) {
      return res.status(503).json({ success: false, message: 'Voucher service is unavailable right now.' });
    }
    const { code, orderId, email } = req.body || {};
    const result = await redeemVoucherRequest({ code, orderId, email });
    if (!result.ok) {
      return res.status(result.status).json({ success: false, message: result.message });
    }
    return res.status(200).json({ success: true, alreadyRecorded: Boolean(result.alreadyRecorded) });
  } catch (err) {
    console.error('Vouchers redeem error:', err);
    return res.status(500).json({ success: false, message: 'Could not record the redemption.' });
  }
});

/**
 * GET /api/vouchers   (admin only)
 * The full voucher list, including recipients and usage history.
 */
router.get('/', requireAdmin, async (req, res) => {
  try {
    if (!isSupabaseReady || !supabase) {
      return res.status(200).json({ success: true, data: [] });
    }
    const promos = await loadAllVoucherPromos();
    return res.status(200).json({ success: true, data: promos.map(voucherFromPromo) });
  } catch (err) {
    console.error('Vouchers GET error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/vouchers   (admin only)
 * Create or update a voucher.
 */
router.post('/', requireAdmin, async (req, res) => {
  try {
    const v = req.body || {};
    const code = String(v.code || '').toUpperCase().trim();
    if (!code) {
      return res.status(400).json({ success: false, message: 'Voucher code is required' });
    }

    const discountType = v.discountType === 'percentage' ? 'percentage' : 'fixed';
    const discountValue = Math.max(0, parseFloat(v.discountValue || 0));
    const minOrderAmount = Math.max(0, parseFloat(v.minOrderAmount || 0));
    const voucherType = v.voucherType === 'reusable' ? 'reusable' : 'single';
    const maxUses = Math.max(1, parseInt(v.maxUses || 1, 10));
    const isUsed = voucherType === 'reusable' ? false : Boolean(v.isUsed);
    const usedCount = parseInt(v.usedCount || (isUsed ? 1 : 0), 10);

    const extraPayload = {
      discountType,
      voucherType,
      excludeDiscountedItems: Boolean(v.excludeDiscountedItems),
      maxUses,
      usedCount,
      isUsed,
      recipientName: v.recipientName || '',
      recipientEmail: v.recipientEmail || '',
      notes: v.notes || '',
      usedByOrderId: v.usedByOrderId || null,
      usedByEmail: v.usedByEmail || null,
      usedAt: v.usedAt || null,
      usageLog: Array.isArray(v.usageLog) ? v.usageLog : []
    };

    const promoPayload = {
      code,
      title: `[ATELIER_VOUCHER] ${extraPayload.notes || 'Private Credit'}`,
      badge_label: `VOUCH:${JSON.stringify(extraPayload)}`,
      discount_type: discountType === 'percentage' ? 'percentage' : 'fixed_amount',
      discount_value: discountValue,
      min_order_amount_lkr: minOrderAmount,
      applied_product_ids: [],
      is_active: v.isActive !== false,
      expires_at: v.expiresAt || null
    };

    if (isSupabaseReady && supabase) {
      const { data: existing } = await supabase
        .from('promotions')
        .select('id')
        .eq('code', code)
        .maybeSingle();

      if (existing?.id) {
        await supabase.from('promotions').update(promoPayload).eq('id', existing.id);
      } else {
        await supabase.from('promotions').insert(promoPayload);
      }
    }

    return res.status(200).json({ success: true, data: { ...v, code } });
  } catch (err) {
    console.error('Vouchers POST error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * DELETE /api/vouchers/:code   (admin only)
 */
router.delete('/:code', requireAdmin, async (req, res) => {
  try {
    const code = String(req.params.code || '').toUpperCase().trim();
    if (!code) {
      return res.status(400).json({ success: false, message: 'Voucher code is required' });
    }

    if (isSupabaseReady && supabase) {
      await supabase.from('promotions').delete().eq('code', code);
    }

    return res.status(200).json({ success: true, message: `Voucher ${code} deleted` });
  } catch (err) {
    console.error('Vouchers DELETE error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

export default router;
