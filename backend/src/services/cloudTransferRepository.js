import { randomUUID } from 'crypto';
import { db } from '../config/database.js';
import { TRANSFER_STATUSES, redactSensitiveText } from './cloudTransferErrors.js';

function nowIso() {
	return new Date().toISOString();
}

function mapJob(row) {
	if (!row) return row;
	return {
		...row,
		source_is_folder: Boolean(row.source_is_folder),
		cancellation_requested: Boolean(row.cancellation_requested),
	};
}

function mapItem(row) {
	if (!row) return row;
	return row;
}

function jsonOrNull(value) {
	if (value === undefined || value === null) return null;
	return JSON.stringify(value);
}

export function createTransferJob(record) {
	const id = record.id || randomUUID();
	const timestamp = nowIso();
	const payload = {
		id,
		user_id: record.user_id,
		mode: record.mode,
		status: record.status || TRANSFER_STATUSES.QUEUED,
		conflict_strategy: record.conflict_strategy,
		source_account_id: record.source_account_id,
		source_provider: record.source_provider,
		source_file_id: record.source_file_id,
		source_remote_file_id: record.source_remote_file_id,
		source_virtual_path: record.source_virtual_path,
		source_file_name: record.source_file_name,
		source_is_folder: record.source_is_folder ? 1 : 0,
		source_size: Number(record.source_size || 0),
		source_mime_type: record.source_mime_type || null,
		destination_account_id: record.destination_account_id,
		destination_provider: record.destination_provider,
		destination_folder_id: record.destination_folder_id || null,
		destination_remote_parent_id: record.destination_remote_parent_id || null,
		destination_virtual_path: record.destination_virtual_path,
		destination_name: record.destination_name || null,
		total_items: Number(record.total_items || 0),
		total_bytes: Number(record.total_bytes || 0),
		max_retries: Number(record.max_retries ?? 3),
		created_at: timestamp,
		queued_at: timestamp,
		updated_at: timestamp,
	};

	db.prepare(`
		INSERT INTO cloud_transfer_jobs (
			id, user_id, mode, status, conflict_strategy,
			source_account_id, source_provider, source_file_id, source_remote_file_id,
			source_virtual_path, source_file_name, source_is_folder, source_size, source_mime_type,
			destination_account_id, destination_provider, destination_folder_id, destination_remote_parent_id,
			destination_virtual_path, destination_name, total_items, total_bytes,
			max_retries, created_at, queued_at, updated_at
		) VALUES (
			@id, @user_id, @mode, @status, @conflict_strategy,
			@source_account_id, @source_provider, @source_file_id, @source_remote_file_id,
			@source_virtual_path, @source_file_name, @source_is_folder, @source_size, @source_mime_type,
			@destination_account_id, @destination_provider, @destination_folder_id, @destination_remote_parent_id,
			@destination_virtual_path, @destination_name, @total_items, @total_bytes,
			@max_retries, @created_at, @queued_at, @updated_at
		)
	`).run(payload);

	return getTransferJobById(record.user_id, id);
}

export function getTransferJobById(userId, id) {
	return mapJob(db.prepare('SELECT * FROM cloud_transfer_jobs WHERE user_id = ? AND id = ?').get(userId, id));
}

export function getTransferJobAnyUser(id) {
	return mapJob(db.prepare('SELECT * FROM cloud_transfer_jobs WHERE id = ?').get(id));
}

export function listTransferJobs(userId, options = {}) {
	const limit = Math.min(Math.max(Number(options.limit || 50), 1), 100);
	const offset = Math.max(Number(options.offset || 0), 0);
	const params = [userId];
	const filters = ['user_id = ?'];

	if (options.status) {
		filters.push('status = ?');
		params.push(options.status);
	}

	params.push(limit, offset);

	return db.prepare(`
		SELECT *
		FROM cloud_transfer_jobs
		WHERE ${filters.join(' AND ')}
		ORDER BY created_at DESC
		LIMIT ? OFFSET ?
	`).all(...params).map(mapJob);
}

export function listTransferItems(jobId) {
	return db.prepare(`
		SELECT *
		FROM cloud_transfer_items
		WHERE job_id = ?
		ORDER BY created_at ASC
	`).all(jobId).map(mapItem);
}

export function listTransferLogs(jobId, limit = 50) {
	return db.prepare(`
		SELECT *
		FROM cloud_transfer_logs
		WHERE job_id = ?
		ORDER BY created_at DESC
		LIMIT ?
	`).all(jobId, Math.min(Math.max(Number(limit || 50), 1), 200));
}

export function getTransferJobDetail(userId, id) {
	const job = getTransferJobById(userId, id);
	if (!job) return null;
	return {
		...job,
		items: listTransferItems(id),
		logs: listTransferLogs(id),
	};
}

export function addTransferLog(jobId, { itemId = null, level = 'info', event, message, context = null }) {
	let contextJson = null;
	if (context !== undefined && context !== null) {
		const rawJson = JSON.stringify(context);
		contextJson = redactSensitiveText(rawJson);
	}

	const payload = {
		id: randomUUID(),
		job_id: jobId,
		item_id: itemId,
		level,
		event,
		message: redactSensitiveText(message || event),
		context_json: contextJson,
	};

	db.prepare(`
		INSERT INTO cloud_transfer_logs (id, job_id, item_id, level, event, message, context_json)
		VALUES (@id, @job_id, @item_id, @level, @event, @message, @context_json)
	`).run(payload);

	return payload;
}

export function createTransferItems(job, items) {
	const insert = db.prepare(`
		INSERT INTO cloud_transfer_items (
			id, job_id, user_id, status, item_type,
			source_file_id, source_remote_file_id, source_virtual_path, source_file_name,
			source_mime_type, source_size, destination_virtual_path, destination_name,
			total_bytes, transferred_bytes
		) VALUES (
			@id, @job_id, @user_id, @status, @item_type,
			@source_file_id, @source_remote_file_id, @source_virtual_path, @source_file_name,
			@source_mime_type, @source_size, @destination_virtual_path, @destination_name,
			@total_bytes, @transferred_bytes
		)
	`);

	const save = db.transaction(() => {
		for (const item of items) {
			insert.run({
				id: item.id || randomUUID(),
				job_id: job.id,
				user_id: job.user_id,
				status: item.status || TRANSFER_STATUSES.QUEUED,
				item_type: item.item_type,
				source_file_id: item.source_file_id,
				source_remote_file_id: item.source_remote_file_id,
				source_virtual_path: item.source_virtual_path,
				source_file_name: item.source_file_name,
				source_mime_type: item.source_mime_type || null,
				source_size: Number(item.source_size || 0),
				destination_virtual_path: item.destination_virtual_path,
				destination_name: item.destination_name,
				total_bytes: Number(item.total_bytes || 0),
				transferred_bytes: Number(item.transferred_bytes || 0),
			});
		}

		db.prepare(`
			UPDATE cloud_transfer_jobs
			SET total_items = ?,
				total_bytes = ?,
				updated_at = CURRENT_TIMESTAMP
			WHERE id = ?
		`).run(items.length, items.reduce((sum, item) => sum + Number(item.total_bytes || 0), 0), job.id);
	});

	save();
	return listTransferItems(job.id);
}

export function hasTransferItems(jobId) {
	const row = db.prepare('SELECT COUNT(*) as count FROM cloud_transfer_items WHERE job_id = ?').get(jobId);
	return Number(row?.count || 0) > 0;
}

export function updateTransferJob(id, patch = {}) {
	const allowed = [
		'status',
		'started_at',
		'completed_at',
		'cancelled_at',
		'queued_at',
		'error_code',
		'error_message',
		'cancellation_requested',
		'retry_count',
		'progress_percentage',
		'transferred_bytes',
		'total_bytes',
		'total_items',
		'completed_items',
		'failed_items',
		'skipped_items',
	];
	const entries = Object.entries(patch).filter(([key]) => allowed.includes(key));
	if (!entries.length) return getTransferJobAnyUser(id);

	const assignments = entries.map(([key]) => `${key} = @${key}`);
	const payload = { id };
	for (const [key, value] of entries) {
		payload[key] = typeof value === 'boolean' ? (value ? 1 : 0) : value;
	}
	payload.updated_at = nowIso();

	db.prepare(`
		UPDATE cloud_transfer_jobs
		SET ${assignments.join(', ')}, updated_at = @updated_at
		WHERE id = @id
	`).run(payload);

	return getTransferJobAnyUser(id);
}

export function updateTransferItem(id, patch = {}) {
	const allowed = [
		'status',
		'started_at',
		'completed_at',
		'error_code',
		'error_message',
		'retry_count',
		'transferred_bytes',
		'total_bytes',
		'destination_name',
		'destination_virtual_path',
		'destination_remote_file_id',
		'destination_remote_parent_id',
	];
	const entries = Object.entries(patch).filter(([key]) => allowed.includes(key));
	if (!entries.length) return null;

	const assignments = entries.map(([key]) => `${key} = @${key}`);
	const payload = { id, updated_at: nowIso() };
	for (const [key, value] of entries) {
		payload[key] = value;
	}

	db.prepare(`
		UPDATE cloud_transfer_items
		SET ${assignments.join(', ')}, updated_at = @updated_at
		WHERE id = @id
	`).run(payload);

	return db.prepare('SELECT * FROM cloud_transfer_items WHERE id = ?').get(id);
}

export function refreshTransferJobProgress(jobId) {
	const row = db.prepare(`
		SELECT
			COUNT(*) as total_items,
			SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed_items,
			SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed_items,
			SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) as skipped_items,
			COALESCE(SUM(total_bytes), 0) as total_bytes,
			COALESCE(SUM(transferred_bytes), 0) as transferred_bytes
		FROM cloud_transfer_items
		WHERE job_id = ?
	`).get(jobId);

	const totalBytes = Number(row.total_bytes || 0);
	const transferredBytes = Number(row.transferred_bytes || 0);
	const totalItems = Number(row.total_items || 0);
	const doneItems = Number(row.completed_items || 0) + Number(row.skipped_items || 0);
	const progress = totalBytes
		? Math.min(100, Math.round((transferredBytes / totalBytes) * 100))
		: totalItems
			? Math.round((doneItems / totalItems) * 100)
			: 0;

	return updateTransferJob(jobId, {
		total_items: totalItems,
		completed_items: Number(row.completed_items || 0),
		failed_items: Number(row.failed_items || 0),
		skipped_items: Number(row.skipped_items || 0),
		total_bytes: totalBytes,
		transferred_bytes: transferredBytes,
		progress_percentage: progress,
	});
}

export function claimNextQueuedTransferJob() {
	const claim = db.transaction(() => {
		const job = db.prepare(`
			SELECT *
			FROM cloud_transfer_jobs
			WHERE status = 'queued'
			ORDER BY queued_at ASC, created_at ASC
			LIMIT 1
		`).get();

		if (!job) return null;

		const result = db.prepare(`
			UPDATE cloud_transfer_jobs
			SET status = 'transferring',
				started_at = COALESCE(started_at, CURRENT_TIMESTAMP),
				error_code = NULL,
				error_message = NULL,
				updated_at = CURRENT_TIMESTAMP
			WHERE id = ?
				AND status = 'queued'
				AND cancellation_requested = 0
		`).run(job.id);

		if (!result.changes) return null;
		return db.prepare('SELECT * FROM cloud_transfer_jobs WHERE id = ?').get(job.id);
	});

	return mapJob(claim());
}

export function requestTransferCancellation(userId, id) {
	const job = getTransferJobById(userId, id);
	if (!job) return null;

	if ([TRANSFER_STATUSES.COMPLETED, TRANSFER_STATUSES.FAILED, TRANSFER_STATUSES.CANCELLED, TRANSFER_STATUSES.SKIPPED].includes(job.status)) {
		return job;
	}

	if ([TRANSFER_STATUSES.PENDING, TRANSFER_STATUSES.QUEUED].includes(job.status)) {
		return updateTransferJob(id, {
			status: TRANSFER_STATUSES.CANCELLED,
			cancellation_requested: 1,
			cancelled_at: nowIso(),
			progress_percentage: job.progress_percentage,
		});
	}

	return updateTransferJob(id, {
		cancellation_requested: 1,
	});
}

export function retryTransferJob(userId, id) {
	const job = getTransferJobById(userId, id);
	if (!job) return null;
	if (![TRANSFER_STATUSES.FAILED, TRANSFER_STATUSES.PARTIALLY_COMPLETED].includes(job.status)) {
		throw new Error('Only failed or partially completed transfers can be retried');
	}
	if (Number(job.retry_count || 0) >= Number(job.max_retries || 3)) {
		throw new Error('Transfer retry limit has been reached');
	}

	db.prepare(`
		UPDATE cloud_transfer_items
		SET status = 'queued',
			error_code = NULL,
			error_message = NULL,
			transferred_bytes = CASE WHEN status = 'completed' THEN transferred_bytes ELSE 0 END,
			updated_at = CURRENT_TIMESTAMP
		WHERE job_id = ?
			AND status IN ('failed', 'cancelled')
	`).run(id);

	return updateTransferJob(id, {
		status: TRANSFER_STATUSES.QUEUED,
		queued_at: nowIso(),
		cancellation_requested: 0,
		error_code: null,
		error_message: null,
		retry_count: Number(job.retry_count || 0) + 1,
	});
}

export function recoverInterruptedTransferJobs() {
	db.prepare(`
		UPDATE cloud_transfer_jobs
		SET status = 'failed',
			error_code = 'worker_interrupted',
			error_message = 'Transfer worker stopped before the job finished',
			updated_at = CURRENT_TIMESTAMP
		WHERE status = 'transferring'
	`).run();

	db.prepare(`
		UPDATE cloud_transfer_items
		SET status = 'failed',
			error_code = 'worker_interrupted',
			error_message = 'Transfer worker stopped before the item finished',
			updated_at = CURRENT_TIMESTAMP
		WHERE status = 'transferring'
	`).run();
}

export function isCancellationRequested(jobId) {
	const row = db.prepare('SELECT cancellation_requested FROM cloud_transfer_jobs WHERE id = ?').get(jobId);
	return Boolean(row?.cancellation_requested);
}
