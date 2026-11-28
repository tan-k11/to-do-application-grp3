import { Router } from 'express';
import { breakDownTask, getWeeklySummary } from '../controllers/aiController.js';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../middleware/errorMiddleware.js';

const router = Router();
router.use(authenticateToken);
router.post('/breakdown', asyncHandler(breakDownTask));
router.get('/weekly-summary', asyncHandler(getWeeklySummary));

export default router;
