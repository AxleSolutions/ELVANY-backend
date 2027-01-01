import express from 'express';
import { 
  getOffers, 
  createOffer, 
  updateOffer, 
  toggleOfferStatus,
  togglePromotionsSection,
  deleteOffer
} from '../controllers/offersController.js';

import { requireAdmin } from '../middlewares/authMiddleware.js';

const router = express.Router();

router.get('/', getOffers);
router.post('/', requireAdmin, createOffer);
router.put('/:id', requireAdmin, updateOffer);
router.patch('/:id/toggle', requireAdmin, toggleOfferStatus);
router.patch('/:id/promotions-section', requireAdmin, togglePromotionsSection);
router.delete('/:id', requireAdmin, deleteOffer);

export default router;

