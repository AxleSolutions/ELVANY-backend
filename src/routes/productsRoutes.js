import express from 'express';
import { 
  getProducts, 
  getProductBySlug, 
  createProduct, 
  updateProduct, 
  toggleProductStatus,
  deleteProduct 
} from '../controllers/productsController.js';

import { requireAdmin } from '../middlewares/authMiddleware.js';

const router = express.Router();

router.get('/', getProducts);
router.get('/:slug', getProductBySlug);
router.post('/', requireAdmin, createProduct);
router.put('/:id', requireAdmin, updateProduct);
router.patch('/:id/toggle', requireAdmin, toggleProductStatus);
router.delete('/:id', requireAdmin, deleteProduct);


export default router;

