import express from 'express';
import { getPopupAd, updatePopupAd } from '../controllers/popupAdController.js';

import { requireAdmin } from '../middlewares/authMiddleware.js';

const router = express.Router();

router.get('/', getPopupAd);
router.put('/', requireAdmin, updatePopupAd);
router.post('/', requireAdmin, updatePopupAd);

export default router;
