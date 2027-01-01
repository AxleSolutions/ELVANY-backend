import { supabase, isSupabaseReady } from '../config/supabase.js';

/**
 * Server-side voucher engine.
 *
 * Customers never download the voucher list. The checkout sends a code and the server
 * answers valid / not valid, so codes cannot be harvested. The rules mirror the old
 * browser check (validateVoucher in the frontend) and orderPricing.loadVoucher.
 */

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

const normalizeCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// ---- Brute-force protection (per client IP, in memory) -------------------------------
const attempts = new Map(); // ip -> { failed, lockUntil }

function lockStatus(ip) {
  const entry = attempts.get(ip);
  if (entry?.lockUntil && entry.lockUntil > Date.now()) {
    return { locked: true, minutes: Math.ceil((entry.lockUntil - Date.now()) / 60000) };
  }
  if (entry?.lockUntil) attempts.delete(ip); // lockout elapsed
  return { locked: false, minutes: 0 };
}

function recordFailure(ip) {
  if (attempts.size > 5000) {
    for (const [k, v] of attempts) if (!v.lockUntil || v.lockUntil < Date.now()) attempts.delete(k);
  }
  const entry = attempts.get(ip) || { failed: 0, lockUntil: null };
  entry.failed += 1;
  if (entry.failed >= MAX_FAILED_ATTEMPTS) entry.lockUntil = Date.now() + LOCKOUT_MS;
  attempts.set(ip, entry);
  return {
    locked: Boolean(entry.lockUntil),
    minutes: entry.lockUntil ? Math.ceil(LOCKOUT_MS / 60000) : 0,
    remaining: Math.max(0, MAX_FAILED_ATTEMPTS - entry.failed)
  };
}

const clearFailures = (ip) => attempts.delete(ip);

// ---- Row <-> voucher mapping -----------------------------------------------------------
function parseExtra(promo) {
  try {
    const raw = promo.badge_label || '';
    const json = raw.startsWith('VOUCH:') ? raw.slice(6) : raw.startsWith('{') ? raw : '{}';
    return JSON.parse(json);
  } catch {
    return {};
  }
}

/** Full voucher record (admin use only: includes recipient email and usage history). */
export function voucherFromPromo(p) {
  const extra = parseExtra(p);
  const isPercentage = extra.discountType === 'percentage' || p.discount_type === 'percentage';
  const voucherType = extra.voucherType === 'reusable' ? 'reusable' : 'single';
  const isUsed = voucherType === 'reusable'
    ? false
    : Boolean(extra.isUsed || (extra.usedCount >= (extra.maxUses || 1)));

  return {
    id: p.id,
    code: String(p.code || '').toUpperCase().trim(),
    discountType: isPercentage ? 'percentage' : 'fixed',
    discountValue: parseFloat(p.discount_value || 0),
    minOrderAmount: parseFloat(p.min_order_amount_lkr || 0),
    voucherType,
    excludeDiscountedItems: Boolean(extra.excludeDiscountedItems),
    maxUses: parseInt(extra.maxUses || 1, 10),
    usedCount: parseInt(extra.usedCount || (isUsed ? 1 : 0), 10),
    isUsed,
    isActive: p.is_active !== false,
    expiresAt: p.expires_at || null,
    recipientName: extra.recipientName || '',
    recipientEmail: extra.recipientEmail || '',
    notes: extra.notes || p.title?.replace('[ATELIER_VOUCHER]', '').trim() || '',
    usedByOrderId: extra.usedByOrderId || null,
    usedByEmail: extra.usedByEmail || null,
    usedAt: extra.usedAt || null,
    usageLog: Array.isArray(extra.usageLog) ? extra.usageLog : [],
    createdAt: p.created_at
  };
}

/** What a customer's browser is allowed to know about a voucher it just applied. */
function publicVoucher(v) {
  return {
    id: v.id,
    code: v.code,
    discountType: v.discountType,
    discountValue: v.discountValue,
    minOrderAmount: v.minOrderAmount,
    voucherType: v.voucherType,
    excludeDiscountedItems: v.excludeDiscountedItems,
    // Only present when this voucher is bound to the customer, who just proved it by
    // typing that exact email. Checkout uses it to unlink the voucher if the email changes.
    recipientEmail: v.recipientEmail || ''
  };
}

export async function loadAllVoucherPromos() {
  if (!isSupabaseReady || !supabase) return [];
  const { data, error } = await supabase
    .from('promotions')
    .select('*')
    .or('title.ilike.%[ATELIER_VOUCHER]%,badge_label.ilike.VOUCH:%')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

async function findPromoByCode(code) {
  const norm = normalizeCode(code);
  if (!norm) return null;
  const promos = await loadAllVoucherPromos();
  return promos.find((p) => normalizeCode(p.code) === norm) || null;
}

const isRedeemed = (v) =>
  v.voucherType !== 'reusable' && Boolean(v.isUsed || (v.usedCount || 0) >= (v.maxUses || 1));

function eligibleSubtotal(voucher, items) {
  return items.reduce((sum, it) => {
    const qty = Math.max(1, parseInt(it.qty || 1, 10));
    const unit = Number(it.unitPrice) || 0;
    const orig = Number(it.originalPrice) || unit;
    if (voucher.excludeDiscountedItems && orig > unit) return sum;
    return sum + unit * qty;
  }, 0);
}

const fail = (error, extra = {}) => ({ valid: false, error, ...extra });

/**
 * Validate a voucher for a checkout. Returns { valid, ... } and never the voucher list.
 */
export async function validateVoucherRequest({ code, subtotal, email, items }, ip) {
  const lock = lockStatus(ip);
  if (lock.locked) {
    return fail(
      `Security Lockout Active: Too many invalid voucher attempts. Voucher verification is temporarily locked for ${lock.minutes} more minute(s). Please contact concierge support.`,
      { isRateLimited: true, remainingMinutes: lock.minutes }
    );
  }

  const cleanCode = String(code || '').trim().toUpperCase().slice(0, 64);
  if (!normalizeCode(cleanCode)) return fail('Please enter a valid voucher code.');

  const failWithAttempt = (message) => {
    const r = recordFailure(ip);
    if (r.locked) {
      return fail(
        `Security Lockout Triggered: ${MAX_FAILED_ATTEMPTS} failed attempts reached. Voucher verification is locked for ${r.minutes} minutes.`,
        { isRateLimited: true, remainingMinutes: r.minutes }
      );
    }
    return fail(`${message} (${r.remaining} attempt${r.remaining === 1 ? '' : 's'} remaining before security lock)`);
  };

  const promo = await findPromoByCode(cleanCode);
  if (!promo) return failWithAttempt(`Voucher code "${cleanCode}" was not found or is invalid.`);

  const voucher = voucherFromPromo(promo);

  if (voucher.isActive === false) {
    recordFailure(ip);
    return fail(`Voucher code "${cleanCode}" has been deactivated.`);
  }

  // Recipient binding
  const assigned = String(voucher.recipientEmail || '').trim().toLowerCase();
  if (assigned) {
    const provided = String(email || '').trim().toLowerCase();
    if (!provided) {
      return fail('This voucher is exclusive to a specific client. Please fill in your email address in Step 1 to apply.');
    }
    if (provided !== assigned) {
      const masked = assigned.replace(/^(.{2})(.*)(@.*)$/, '$1***$3');
      return failWithAttempt(`Access Denied: This voucher is exclusively assigned to ${masked}. Your checkout email does not match.`);
    }
  }

  if (voucher.expiresAt) {
    const exp = new Date(voucher.expiresAt).getTime();
    if (!Number.isNaN(exp) && Date.now() > exp) {
      recordFailure(ip);
      return fail(`Voucher "${cleanCode}" expired on ${new Date(voucher.expiresAt).toLocaleDateString('en-GB')}.`);
    }
  }

  if (isRedeemed(voucher)) {
    recordFailure(ip);
    const detail = voucher.usedByOrderId ? ' on a previous order' : '';
    return fail(`Voucher "${cleanCode}" has already been redeemed${detail} (Single-use only).`);
  }

  // Money side: never trust a negative or absurd subtotal from the browser
  let base = Math.max(0, Number(subtotal) || 0);
  if (voucher.excludeDiscountedItems && Array.isArray(items)) {
    const eligible = eligibleSubtotal(voucher, items);
    if (eligible <= 0) {
      return fail(`Voucher "${cleanCode}" can't be used on items that already have a discount. Your cart has no full-price items.`);
    }
    base = eligible;
  }

  if (voucher.minOrderAmount > 0 && base < voucher.minOrderAmount) {
    return fail(
      `Voucher requires a minimum order subtotal of LKR ${voucher.minOrderAmount.toLocaleString('en-US')} (current subtotal is LKR ${Math.round(base).toLocaleString('en-US')}).`
    );
  }

  clearFailures(ip);

  const discountAmount = voucher.discountType === 'percentage'
    ? Math.round(base * (voucher.discountValue / 100))
    : Math.min(voucher.discountValue, base);

  return { valid: true, voucher: publicVoucher(voucher), discountAmount, code: cleanCode };
}

/**
 * Mark a voucher as used after an order was placed with it.
 * The order must already exist and must record this voucher, so a stranger who only
 * knows a code cannot burn it.
 */
export async function redeemVoucherRequest({ code, orderId, email }) {
  const cleanOrderId = String(orderId || '').trim();
  if (!normalizeCode(code) || !cleanOrderId) {
    return { ok: false, status: 400, message: 'Voucher code and order ID are required.' };
  }

  const { data: order } = await supabase
    .from('orders')
    .select('order_code, customer_email, delivery_address')
    .ilike('order_code', cleanOrderId)
    .maybeSingle();

  if (!order) return { ok: false, status: 404, message: 'Order not found.' };

  const usedOnOrder = order.delivery_address?.voucherCode
    || order.delivery_address?.voucher_code
    || order.delivery_address?.appliedVoucher?.code
    || '';
  if (normalizeCode(usedOnOrder) !== normalizeCode(code)) {
    return { ok: false, status: 403, message: 'This order did not use that voucher.' };
  }

  const promo = await findPromoByCode(code);
  if (!promo) return { ok: false, status: 404, message: 'Voucher not found.' };

  const voucher = voucherFromPromo(promo);
  const log = voucher.usageLog;

  // Idempotent: redeeming the same order twice changes nothing
  if (log.some((entry) => String(entry.orderId || '').toLowerCase() === cleanOrderId.toLowerCase())) {
    return { ok: true, alreadyRecorded: true };
  }

  const usedCount = voucher.usedCount + 1;
  const reusable = voucher.voucherType === 'reusable';
  const usedEmail = String(email || order.customer_email || '').trim().toLowerCase() || null;
  const now = new Date().toISOString();

  const extra = {
    ...parseExtra(promo),
    discountType: voucher.discountType,
    voucherType: voucher.voucherType,
    excludeDiscountedItems: voucher.excludeDiscountedItems,
    maxUses: voucher.maxUses,
    usedCount,
    isUsed: reusable ? false : usedCount >= voucher.maxUses,
    usedByOrderId: cleanOrderId,
    usedByEmail: usedEmail,
    usedAt: now,
    usageLog: [...log, { orderId: cleanOrderId, email: usedEmail, at: now }].slice(-200)
  };

  const { error } = await supabase
    .from('promotions')
    .update({ badge_label: `VOUCH:${JSON.stringify(extra)}` })
    .eq('id', promo.id);

  if (error) return { ok: false, status: 500, message: 'Could not record the redemption.' };
  return { ok: true };
}
