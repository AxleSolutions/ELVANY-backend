import express from 'express';
import { 
  createReview, 
  getAllReviews, 
  updateReviewStatus, 
  deleteReview 
} from '../controllers/reviewsController.js';

import { requireAdmin } from '../middlewares/authMiddleware.js';

const router = express.Router();

router.get('/', getAllReviews);
router.post('/', createReview);
router.put('/:id', requireAdmin, updateReviewStatus);
router.delete('/:id', requireAdmin, deleteReview);

export default router;

