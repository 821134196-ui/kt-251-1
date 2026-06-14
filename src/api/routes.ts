import { Router } from 'express';
import { ActivityController } from './controllers/ActivityController';
import { PrizePoolController } from './controllers/PrizePoolController';
import { LotteryController } from './controllers/LotteryController';
import { AdminController } from './controllers/AdminController';

const router = Router();

router.get('/health', (_req, res) => {
  res.json({ code: 0, message: 'ok', data: { status: 'healthy', timestamp: Date.now() } });
});

router.get('/activities', ActivityController.listActivities);
router.get('/activities/:activityId', ActivityController.getActivity);
router.get('/activities/:activityId/eligibility', ActivityController.checkEligibility);
router.post('/activities', ActivityController.createActivity);
router.put('/activities/:activityId', ActivityController.updateActivity);

router.get('/pools/:poolId', PrizePoolController.getPrizePool);
router.get('/pools/:poolId/stock/:prizeId', PrizePoolController.getStock);
router.post('/pools', PrizePoolController.createPrizePool);

router.post('/draw', LotteryController.draw);
router.get('/activities/:activityId/account', LotteryController.getAccountInfo);
router.post('/activities/:activityId/grant-count', LotteryController.grantDrawCount);
router.get('/activities/:activityId/history', LotteryController.getDrawHistory);
router.get('/activities/:activityId/broadcast', LotteryController.getBroadcast);

router.get('/admin/activities/:activityId/dashboard', AdminController.getDashboard);
router.get('/admin/activities/:activityId/records', AdminController.getActivityDrawRecords);
router.get('/admin/activities/:activityId/pending-reviews', AdminController.getPendingReviews);
router.post('/admin/draws/:drawId/review', AdminController.reviewDraw);
router.post('/admin/blacklist', AdminController.addBlacklist);
router.delete('/admin/blacklist/:entityType/:entityValue', AdminController.removeBlacklist);
router.post('/admin/delivery/process', AdminController.processDeliveryQueue);
router.post('/admin/risk-rules', AdminController.createRiskRule);

export { router as apiRouter };
