import { supabase } from '../config/supabase.js';
import { getStoreConfig } from './settingsService.js';

/**
 * Server-side order pricing.
 *
 * The browser (localStorage cart) is NOT trusted for money. The client only tells us
 * WHICH products, size/colour and quantity, plus a voucher code. Every price, discount,
 * voucher amount, delivery fee and total is recomputed here from the database.
 */

// Delivery fee and free-delivery threshold live in the store_config table (admin: Store Configuration).
const MAX_QTY_PER_LINE = 50;
const MAX_KOKO_SURCHARGE_RATE = 0.1;

// Bespoke (custom lab) prices are computed in the browser from fabric + extra prints.
// We can't re-derive them, so enforce the cheapest possible price as a floor.
const BESPOKE_MIN_UNIT_PRICE_LKR = 2450;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class OrderPricingError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OrderPricingError';
    this.status = 400;
  }
}

const normalizeCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function parseVoucherExtra(promo) {
  try {
    const raw = promo.badge_label || '';
    const json = raw.startsWith('VOUCH:') ? raw.slice(6) : raw.startsWith('{') ? raw : '{}';
    return JSON.parse(json);
  } catch {
    return {};
  }
}

/** Live catalog unit price for a product, including any active offer. */
function catalogPrice(product, activePromos) {
  const base = parseFloat(product.base_price_lkr || product.original_price_lkr);
  if (!Number.isFinite(base) || base < 0) {
    throw new OrderPricingError(`"${product.title}" has no valid price.`);
  }
  const promo = activePromos.find(
    (p) => Array.isArray(p.applied_product_ids) && p.applied_product_ids.includes(product.id)
  );
  if (!promo) return { unit: base, original: base };

  const disc = parseFloat(promo.discount_value || 0);
  const unit =
    promo.discount_type === 'percentage'
      ? Math.round(base * (1 - disc / 100))
      : Math.max(0, base - disc);
  return { unit, original: Math.max(base, unit) };
}

async function loadVoucher(code, customerEmail) {
  const norm = normalizeCode(code);
  if (!norm) return null;

  const { data: promos } = await supabase
    .from('promotions')
    .select('*')
    .or('title.ilike.%[ATELIER_VOUCHER]%,badge_label.ilike.VOUCH:%');

  const promo = (promos || []).find((p) => normalizeCode(p.code) === norm);
  if (!promo) throw new OrderPricingError(`Voucher "${code}" is not valid.`);

  const extra = parseVoucherExtra(promo);
  if (promo.is_active === false) throw new OrderPricingError('This voucher has been deactivated.');
  if (promo.expires_at && new Date(promo.expires_at) < new Date()) {
    throw new OrderPricingError('This voucher has expired.');
  }

  const maxUses = parseInt(extra.maxUses || 1, 10);
  const usedCount = parseInt(extra.usedCount || 0, 10);
  const reusable = extra.voucherType === 'reusable';
  if (!reusable && (extra.isUsed || usedCount >= maxUses)) {
    throw new OrderPricingError('This voucher has already been redeemed.');
  }

  const assigned = String(extra.recipientEmail || '').trim().toLowerCase();
  if (assigned && assigned !== String(customerEmail || '').trim().toLowerCase()) {
    throw new OrderPricingError('This voucher is assigned to a different customer.');
  }

  return {
    code: promo.code,
    percentage: extra.discountType === 'percentage' || promo.discount_type === 'percentage',
    value: parseFloat(promo.discount_value || 0),
    minOrder: parseFloat(promo.min_order_amount_lkr || 0),
    excludeDiscountedItems: Boolean(extra.excludeDiscountedItems)
  };
}

/**
 * @param {{items: object[], voucherCode?: string, customerEmail?: string, isKoko?: boolean, clientKokoSurcharge?: number}} input
 * @returns priced line items and totals (all LKR, whole numbers)
 */
export async function priceOrder({ items, voucherCode, customerEmail, isKoko = false, clientKokoSurcharge = 0 }) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new OrderPricingError('Order has no items.');
  }

  const regularIds = [
    ...new Set(
      items
        .filter((i) => !i.isBespokeCustom)
        .map((i) => i.productId || i.id)
    )
  ];
  if (regularIds.some((id) => !UUID_RE.test(String(id || '')))) {
    throw new OrderPricingError('One or more items are not valid catalog products.');
  }

  let products = [];
  let activePromos = [];
  if (regularIds.length > 0) {
    const [{ data: prods, error }, { data: promos }] = await Promise.all([
      supabase.from('products').select('id, title, base_price_lkr, original_price_lkr').in('id', regularIds),
      supabase.from('promotions').select('*').eq('is_active', true)
    ]);
    if (error) throw error;
    products = prods || [];
    const now = new Date();
    activePromos = (promos || []).filter((p) => {
      if (String(p.title || '').includes('[ATELIER_VOUCHER]')) return false;
      if ((p.badge_label || '').startsWith('VOUCH:')) return false;
      if (p.expires_at && new Date(p.expires_at) < now) return false;
      if (p.remaining_units !== undefined && p.remaining_units !== null && Number(p.remaining_units) <= 0) return false;
      return true;
    });
  }
  const productMap = new Map(products.map((p) => [p.id, p]));

  let subtotal = 0;
  let originalTotal = 0;
  let voucherBase = 0;

  const pricedItems = items.map((item) => {
    const qty = Math.floor(Number(item.quantity ?? item.qty ?? 1));
    if (!Number.isFinite(qty) || qty < 1 || qty > MAX_QTY_PER_LINE) {
      throw new OrderPricingError('Invalid item quantity.');
    }

    let unit;
    let original;
    let title;
    if (item.isBespokeCustom) {
      const claimed = Math.round(Number(item.priceLKR ?? item.price));
      if (!Number.isFinite(claimed) || claimed < BESPOKE_MIN_UNIT_PRICE_LKR) {
        throw new OrderPricingError('Invalid price for custom design.');
      }
      unit = claimed;
      original = claimed;
      title = item.title || item.name;
    } else {
      const product = productMap.get(item.productId || item.id);
      if (!product) throw new OrderPricingError('A product in your cart is no longer available.');
      ({ unit, original } = catalogPrice(product, activePromos));
      title = product.title;
    }

    subtotal += unit * qty;
    originalTotal += original * qty;
    if (original <= unit) voucherBase += unit * qty; // used when voucher excludes discounted items

    return { ...item, title, name: title, quantity: qty, qty, priceLKR: unit, originalPriceLKR: original };
  });

  const savings = Math.max(0, originalTotal - subtotal);

  let voucherDiscount = 0;
  let voucher = null;
  if (voucherCode) {
    voucher = await loadVoucher(voucherCode, customerEmail);
    const eligible = voucher.excludeDiscountedItems ? voucherBase : subtotal;
    if (eligible <= 0) throw new OrderPricingError('This voucher cannot be used on discounted items.');
    if (voucher.minOrder > 0 && eligible < voucher.minOrder) {
      throw new OrderPricingError(`Voucher needs a minimum order of LKR ${voucher.minOrder.toLocaleString()}.`);
    }
    voucherDiscount = voucher.percentage
      ? Math.round((eligible * voucher.value) / 100)
      : Math.min(eligible, Math.round(voucher.value));
  }

  const { standardDeliveryFeeLKR, freeDeliveryThresholdLKR } = await getStoreConfig();
  const deliveryFee = subtotal > 0 && subtotal < freeDeliveryThresholdLKR ? standardDeliveryFeeLKR : 0;
  const base = Math.max(0, subtotal - voucherDiscount) + deliveryFee;

  const kokoSurcharge = isKoko
    ? Math.round(Math.min(Math.max(0, Number(clientKokoSurcharge) || 0), base * MAX_KOKO_SURCHARGE_RATE))
    : 0;

  return {
    items: pricedItems,
    subtotal,
    savings,
    voucher,
    voucherDiscount,
    deliveryFee,
    kokoSurcharge,
    grandTotal: base + kokoSurcharge
  };
}
