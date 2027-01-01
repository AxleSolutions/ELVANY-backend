import express from 'express';
import { getStoreConfig, updateStoreConfig, SettingsValidationError } from '../services/settingsService.js';

import { requireAdmin } from '../middlewares/authMiddleware.js';

const router = express.Router();

// Public: the storefront needs the delivery fee and free-delivery threshold.
router.get('/', async (req, res) => {
  try {
    res.json({ success: true, data: await getStoreConfig() });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

const save = async (req, res) => {
  try {
    res.json({ success: true, data: await updateStoreConfig(req.body) });
  } catch (err) {
    const status = err instanceof SettingsValidationError ? 400 : 500;
    res.status(status).json({ success: false, message: err.message });
  }
};
router.put('/', requireAdmin, save);
router.post('/', requireAdmin, save);

export default router;
