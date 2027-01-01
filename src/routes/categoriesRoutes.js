import express from 'express';
import { getCategories, saveCategories, deleteCategory } from '../controllers/categoriesController.js';

import { requireAdmin } from '../middlewares/authMiddleware.js';

const router = express.Router();

router.get('/', getCategories);
router.post('/', requireAdmin, saveCategories);
router.put('/', requireAdmin, saveCategories);
router.delete('/:id', requireAdmin, deleteCategory);

export default router;
