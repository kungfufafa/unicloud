import { Router } from 'express';
import { requireAppUser } from '../middleware/authMiddleware.js';
import {
	cancelCloudTransfer,
	createCloudTransfer,
	getCloudTransfer,
	listCloudTransfers,
	retryCloudTransfer,
} from '../services/cloudTransferService.js';
import { wakeCloudTransferWorker } from '../services/cloudTransferWorker.js';

const router = Router();

router.use(requireAppUser);

router.post('/cloud-transfers', (req, res, next) => {
	try {
		const job = createCloudTransfer(req.user.id, req.body || {});
		wakeCloudTransferWorker();
		return res.status(201).json({ data: job });
	} catch (error) {
		next(error);
	}
});

router.get('/cloud-transfers', (req, res, next) => {
	try {
		return res.json({ data: listCloudTransfers(req.user.id, req.query || {}) });
	} catch (error) {
		next(error);
	}
});

router.get('/cloud-transfers/:id', (req, res, next) => {
	try {
		const job = getCloudTransfer(req.user.id, req.params.id);
		if (!job) {
			return res.status(404).json({ error: 'Transfer not found' });
		}
		return res.json({ data: job });
	} catch (error) {
		next(error);
	}
});

router.post('/cloud-transfers/:id/retry', (req, res, next) => {
	try {
		const job = retryCloudTransfer(req.user.id, req.params.id);
		if (!job) {
			return res.status(404).json({ error: 'Transfer not found' });
		}
		wakeCloudTransferWorker();
		return res.json({ data: job });
	} catch (error) {
		next(error);
	}
});

router.post('/cloud-transfers/:id/cancel', (req, res, next) => {
	try {
		const job = cancelCloudTransfer(req.user.id, req.params.id);
		if (!job) {
			return res.status(404).json({ error: 'Transfer not found' });
		}
		return res.json({ data: job });
	} catch (error) {
		next(error);
	}
});

export default router;
