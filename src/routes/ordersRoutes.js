import express from 'express';
import {
  createOrder,
  getOrders,
  trackOrder,
  approvePaymentSlip,
  rejectPaymentSlip,
  updateOrderStatus
} from '../controllers/ordersController.js';

import { attachUser, requireAdmin } from '../middlewares/authMiddleware.js';

const router = express.Router();

// Simple in-memory limit for public order lookups (order IDs are short, so block bulk guessing)
const TRACK_WINDOW_MS = 10 * 60 * 1000;
const TRACK_MAX_LOOKUPS = 30;
const trackAttempts = new Map();

function limitTrackLookups(req, res, next) {
  const now = Date.now();
  const key = req.ip || req.socket?.remoteAddress || 'unknown';

  if (trackAttempts.size > 5000) {
    for (const [ip, entry] of trackAttempts) {
      if (entry.resetAt <= now) trackAttempts.delete(ip);
    }
  }

  const entry = trackAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    trackAttempts.set(key, { count: 1, resetAt: now + TRACK_WINDOW_MS });
    return next();
  }
  if (entry.count >= TRACK_MAX_LOOKUPS) {
    return res.status(429).json({ success: false, message: 'Too many lookups. Please try again in a few minutes.' });
  }
  entry.count += 1;
  next();
}

// Client Endpoints
router.post('/', createOrder);
router.get('/', attachUser, getOrders);

// Public order status lookup by order ID (masked details)
router.get('/track/:orderCode', limitTrackLookups, trackOrder);

// Admin & Concierge Slip Management Endpoints
router.patch('/:orderCode/approve-slip', requireAdmin, approvePaymentSlip);
router.patch('/:orderCode/reject-slip', requireAdmin, rejectPaymentSlip);
router.patch('/:orderCode/status', requireAdmin, updateOrderStatus);

export default router;
