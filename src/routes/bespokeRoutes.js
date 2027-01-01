import express from 'express';
import {
  createBespokeDesign,
  getBespokeDesigns,
  getBespokeDesignById,
  updateBespokeDesign,
  deleteBespokeDesign
} from '../controllers/bespokeController.js';

import { attachUser, requireAdmin } from '../middlewares/authMiddleware.js';

const router = express.Router();

// Public / Customer endpoint to save bespoke configuration
router.post('/', createBespokeDesign);

// Read / Search bespoke designs
router.get('/', requireAdmin, getBespokeDesigns);
router.get('/:id', getBespokeDesignById);

// Admin / Atelier management
router.patch('/:id', attachUser, updateBespokeDesign);
router.delete('/:id', requireAdmin, deleteBespokeDesign);

export default router;
