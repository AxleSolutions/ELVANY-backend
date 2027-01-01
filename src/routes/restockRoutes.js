import express from 'express';
import {
  createRestockRequest,
  getRestockRequests,
  updateRestockRequestStatus,
  deleteRestockRequest
} from '../controllers/restockController.js';

import { requireAdmin } from '../middlewares/authMiddleware.js';

const router = express.Router();

// Public / Customer endpoint to submit re-issue request
router.post('/', createRestockRequest);

// Backoffice Admin endpoints
router.get('/', requireAdmin, getRestockRequests);
router.patch('/:id', requireAdmin, updateRestockRequestStatus);
router.delete('/:id', requireAdmin, deleteRestockRequest);

export default router;
