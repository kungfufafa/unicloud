import { randomUUID } from 'crypto';
import { env } from '../config/env.js';
import { getAccountById } from './accountService.js';
import { createAdapter } from './adapterRegistry.js';
import {
	findFileInAccountPath,
	getFileByRemoteId,
	listFilesByAccountPath,
	listFilesRecursive,
	normalizePath,
} from './fileService.js';
import { syncAccount } from './syncService.js';
import {
	addTransferLog,
	claimNextQueuedTransferJob,
	createTransferItems,
	hasTransferItems,
	isCancellationRequested,
	listTransferItems,
	recoverInterruptedTransferJobs,
	refreshTransferJobProgress,
	updateTransferItem,
	updateTransferJob,
} from './cloudTransferRepository.js';
import {
	TRANSFER_STATUSES,
	classifyTransferError,
	createTransferError,
	isCancelledError,
} from './cloudTransferErrors.js';
import { buildDestinationPlan, buildTransferItems, normalizeTransferPath } from './cloudTransferPlanner.js';

let activeCount = 0;
let wakeTimer = null;
let started = false;

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffMs(attempt) {
	return Math.min(8000, 500 * 2 ** Math.max(0, attempt - 1));
}

function fileRecordFromItem(item, accountId) {
	return {
		id: item.source_file_id,
		cloud_account_id: accountId,
		virtual_path: item.source_virtual_path,
		file_name: item.source_file_name,
		is_folder: item.item_type === 'folder' ? 1 : 0,
		size: item.source_size,
		mime_type: item.source_mime_type,
		remote_file_id: item.source_remote_file_id,
	};
}

function destinationRecordFromConflict(conflict) {
	return {
		...conflict,
		is_folder: conflict.is_folder ? 1 : 0,
	};
}

function isSameSourceConflict(job, item, conflict) {
	if (job.source_account_id !== job.destination_account_id || !conflict) {
		return false;
	}
	if (conflict.id && conflict.id === item.source_file_id) {
		return true;
	}
	if (conflict.remote_file_id && conflict.remote_file_id === item.source_remote_file_id) {
		return true;
	}
	return normalizeTransferPath(conflict.virtual_path) === normalizeTransferPath(item.source_virtual_path)
		&& conflict.file_name === item.source_file_name;
}

function assertNotCancelled(jobId) {
	if (isCancellationRequested(jobId)) {
		throw createTransferError('transfer_cancelled', 'transfer_cancelled');
	}
}

function itemDone(item) {
	return [TRANSFER_STATUSES.COMPLETED, TRANSFER_STATUSES.SKIPPED].includes(item.status);
}

function sourceRecordFromJob(job) {
	const fromRemote = getFileByRemoteId(job.user_id, job.source_account_id, job.source_remote_file_id);
	return {
		id: fromRemote?.id || job.source_file_id,
		cloud_account_id: job.source_account_id,
		virtual_path: job.source_virtual_path,
		file_name: job.source_file_name,
		is_folder: job.source_is_folder ? 1 : 0,
		size: job.source_size,
		mime_type: job.source_mime_type,
		remote_file_id: job.source_remote_file_id,
	};
}

function buildTempReplaceName(fileName) {
	return `.unicloud-replace-${randomUUID()}-${fileName}`;
}

function adapterSupportsReplace(destinationAdapter) {
	const capabilities = destinationAdapter.getCapabilities?.() || {};
	return capabilities.rename !== false;
}

function adapterSupportsMetadataVerification(destinationAdapter) {
	const capabilities = destinationAdapter.getCapabilities?.() || {};
	return capabilities.metadataVerification !== false;
}

function isVerificationUnsupportedError(error) {
	const code = error?.code || '';
	const message = error?.message || '';
	return code === 'metadata_verification_unsupported'
		|| code === 'verification_not_supported'
		|| /metadata[_\s-]?verification[_\s-]?unsupported|verification[_\s-]?not[_\s-]?supported/i.test(message);
}

function assertReplaceSupported(destinationAdapter) {
	if (!adapterSupportsReplace(destinationAdapter)) {
		throw createTransferError('replace_not_supported', 'replace_not_supported');
	}
}

async function ensureItems(job) {
	if (hasTransferItems(job.id)) {
		return listTransferItems(job.id);
	}

	const source = sourceRecordFromJob(job);
	const descendants = source.is_folder
		? listFilesRecursive(job.user_id, job.source_account_id, source)
		: [];
	const items = buildTransferItems({
		source,
		descendants,
		destinationVirtualPath: job.destination_virtual_path,
		destinationName: job.destination_name || '',
	});

	addTransferLog(job.id, {
		event: 'transfer_items_planned',
		message: `Planned ${items.length} transfer item${items.length === 1 ? '' : 's'}`,
		context: { itemCount: items.length },
	});

	return createTransferItems(job, items);
}

function existingNamesForPath(userId, accountId, virtualPath, plannedNamesByPath) {
	const normalizedPath = normalizeTransferPath(virtualPath);
	const names = new Set(
		listFilesByAccountPath(userId, accountId, normalizedPath)
			.map((file) => file.file_name),
	);

	for (const name of plannedNamesByPath.get(normalizedPath) || []) {
		names.add(name);
	}

	return names;
}

async function applyConflictPlan({ job, destinationAdapter, item, plannedNamesByPath, isRootFolder }) {
	const existingNames = existingNamesForPath(job.user_id, job.destination_account_id, item.destination_virtual_path, plannedNamesByPath);
	const desiredName = item.destination_name;
	const strategy = !isRootFolder && job.conflict_strategy === 'rename' ? 'keep_both' : job.conflict_strategy;
	const plan = buildDestinationPlan({
		desiredName,
		existingNames,
		conflictStrategy: strategy,
		destinationName: isRootFolder ? job.destination_name : '',
	});
	let replaceConflict = null;

	if (plan.action === 'skip') {
		updateTransferItem(item.id, {
			status: TRANSFER_STATUSES.SKIPPED,
			completed_at: new Date().toISOString(),
			transferred_bytes: 0,
		});
		refreshTransferJobProgress(job.id);
		addTransferLog(job.id, {
			itemId: item.id,
			event: 'transfer_item_skipped',
			message: `Skipped ${desiredName} because a destination item already exists`,
		});
		return { action: 'skip', fileName: plan.fileName };
	}

	if (plan.action === 'replace') {
		const conflict = findFileInAccountPath(job.user_id, job.destination_account_id, item.destination_virtual_path, plan.fileName);
		if (conflict) {
			if (isSameSourceConflict(job, item, conflict)) {
				throw createTransferError('self_replace_not_allowed', 'self_replace_not_allowed');
			}
			replaceConflict = conflict;
		}
	}

	if (plan.fileName !== item.destination_name) {
		item.destination_name = plan.fileName;
		updateTransferItem(item.id, { destination_name: plan.fileName });
	}

	if (!plannedNamesByPath.has(item.destination_virtual_path)) {
		plannedNamesByPath.set(item.destination_virtual_path, new Set());
	}
	plannedNamesByPath.get(item.destination_virtual_path).add(plan.fileName);

	return { action: 'upload', fileName: plan.fileName, replaceConflict };
}

function rewriteChildDestinationPaths(items, originalRootPath, actualRootPath) {
	for (const child of items) {
		if (child.destination_virtual_path.startsWith(originalRootPath)) {
			child.destination_virtual_path = normalizeTransferPath(`${actualRootPath}${child.destination_virtual_path.slice(originalRootPath.length)}`);
			updateTransferItem(child.id, { destination_virtual_path: child.destination_virtual_path });
		}
	}
}

async function verifyUploadedItem(destinationAdapter, item, uploadResult) {
	if (!uploadResult?.remoteFileId) {
		throw new Error('Destination provider did not return a remote file id');
	}

	if (!adapterSupportsMetadataVerification(destinationAdapter)) {
		return;
	}

	try {
		const metadata = await destinationAdapter.getFileMetadata({
			remote_file_id: uploadResult.remoteFileId,
			virtual_path: item.destination_virtual_path,
			file_name: uploadResult.fileName || item.destination_name,
			size: uploadResult.size || item.source_size,
			mime_type: uploadResult.mimeType || item.source_mime_type,
			is_folder: item.item_type === 'folder' ? 1 : 0,
		});

		const expectedSize = Number(item.source_size || 0);
		const actualSize = Number(metadata?.size ?? uploadResult.size ?? expectedSize);
		if (item.item_type === 'file' && expectedSize && actualSize && actualSize !== expectedSize) {
			throw new Error(`Upload verification failed: expected ${expectedSize} bytes but provider reported ${actualSize}`);
		}
	} catch (error) {
		if (isVerificationUnsupportedError(error)) {
			return;
		}
		throw error;
	}
}

async function deleteReplacementConflict({ job, destinationAdapter, item, replaceConflict }) {
	if (!replaceConflict) return;
	await destinationAdapter.deleteFile(destinationRecordFromConflict(replaceConflict));
	addTransferLog(job.id, {
		itemId: item.id,
		event: 'destination_conflict_replaced',
		message: `Replaced existing destination item ${item.destination_name}`,
	});
}

async function finalizeReplaceUpload({
	job,
	destinationAdapter,
	item,
	replaceConflict,
	uploadResult,
	finalFileName,
}) {
	await verifyUploadedItem(destinationAdapter, {
		...item,
		destination_name: uploadResult.fileName || finalFileName,
	}, uploadResult);
	await deleteReplacementConflict({ job, destinationAdapter, item, replaceConflict });

	const uploadedName = uploadResult.fileName || finalFileName;
	if (uploadedName === finalFileName) {
		return uploadResult;
	}

	assertReplaceSupported(destinationAdapter);
	await destinationAdapter.renameFile({
		remote_file_id: uploadResult.remoteFileId,
		virtual_path: item.destination_virtual_path,
		file_name: uploadedName,
	}, finalFileName);

	return {
		...uploadResult,
		fileName: finalFileName,
	};
}

async function processFolderItem({ job, destinationAdapter, item, replaceConflict }) {
	const finalName = item.destination_name;
	let uploadName = finalName;

	if (replaceConflict) {
		assertReplaceSupported(destinationAdapter);
		uploadName = buildTempReplaceName(finalName);
	}

	const result = await destinationAdapter.createFolder({
		name: uploadName,
		virtualPath: item.destination_virtual_path,
		remoteParentId: null,
	});

	let finalized = result;
	if (replaceConflict) {
		finalized = await finalizeReplaceUpload({
			job,
			destinationAdapter,
			item: { ...item, item_type: 'folder', source_size: 0 },
			replaceConflict,
			uploadResult: {
				remoteFileId: result.remoteFileId,
				remoteParentId: result.remoteParentId,
				fileName: result.fileName || uploadName,
				size: 0,
			},
			finalFileName: finalName,
		});
	}

	updateTransferItem(item.id, {
		status: TRANSFER_STATUSES.COMPLETED,
		completed_at: new Date().toISOString(),
		destination_remote_file_id: finalized.remoteFileId,
		destination_remote_parent_id: finalized.remoteParentId,
		transferred_bytes: 0,
	});
	refreshTransferJobProgress(job.id);
}

async function processFileItem({ job, sourceAdapter, destinationAdapter, item, replaceConflict }) {
	const sourceRecord = fileRecordFromItem(item, job.source_account_id);
	const stream = await sourceAdapter.createDownloadStream(sourceRecord);

	try {
		const exportFileName = stream.transferFileName || item.destination_name;
		const finalFileName = item.destination_name;
		let uploadFileName = exportFileName;

		if (replaceConflict) {
			assertReplaceSupported(destinationAdapter);
			uploadFileName = buildTempReplaceName(finalFileName);
		} else if (exportFileName !== finalFileName) {
			item.destination_name = exportFileName;
			updateTransferItem(item.id, { destination_name: exportFileName });
		}

		const uploadMimeType = stream.transferMimeType || item.source_mime_type || 'application/octet-stream';
		const transferSize = Number(stream.transferSize || item.total_bytes || 0);

		if (transferSize && transferSize !== Number(item.total_bytes || 0)) {
			item.total_bytes = transferSize;
			updateTransferItem(item.id, { total_bytes: transferSize });
			refreshTransferJobProgress(job.id);
		}

		let lastProgressTime = 0;
		let uploadResult = await destinationAdapter.uploadStream({
			stream,
			size: transferSize,
			fileName: uploadFileName,
			mimeType: uploadMimeType,
			virtualPath: item.destination_virtual_path,
			remoteParentId: null,
			onProgress: (bytes) => {
				assertNotCancelled(job.id);
				const now = Date.now();
				if (now - lastProgressTime >= 1000) {
					lastProgressTime = now;
					updateTransferItem(item.id, {
						transferred_bytes: transferSize
							? Math.min(Number(bytes || 0), transferSize)
							: Number(bytes || 0),
					});
					refreshTransferJobProgress(job.id);
				}
			},
		});

		if (replaceConflict) {
			uploadResult = await finalizeReplaceUpload({
				job,
				destinationAdapter,
				item: {
					...item,
					source_mime_type: uploadMimeType,
					source_size: transferSize || 0,
					total_bytes: transferSize || 0,
				},
				replaceConflict,
				uploadResult,
				finalFileName,
			});
		} else {
			await verifyUploadedItem(destinationAdapter, {
				...item,
				destination_name: uploadFileName,
				source_mime_type: uploadMimeType,
				source_size: transferSize || 0,
				total_bytes: transferSize || 0,
			}, uploadResult);
		}

		const finalBytes = Number(uploadResult.size || transferSize || item.total_bytes || 0);
		updateTransferItem(item.id, {
			status: TRANSFER_STATUSES.COMPLETED,
			completed_at: new Date().toISOString(),
			destination_remote_file_id: uploadResult.remoteFileId,
			destination_remote_parent_id: uploadResult.remoteParentId,
			total_bytes: finalBytes,
			transferred_bytes: finalBytes,
		});
		refreshTransferJobProgress(job.id);
	} finally {
		if (stream && typeof stream.destroy === 'function') {
			stream.destroy();
		}
	}
}

async function processItemWithRetry(context) {
	const { job, item } = context;
	let attempt = Number(item.retry_count || 0);

	while (attempt <= Number(job.max_retries || 3)) {
		try {
			assertNotCancelled(job.id);
			updateTransferItem(item.id, {
				status: TRANSFER_STATUSES.TRANSFERRING,
				started_at: new Date().toISOString(),
				error_code: null,
				error_message: null,
			});

			if (item.item_type === 'folder') {
				await processFolderItem(context);
			} else {
				await processFileItem(context);
			}
			return;
		} catch (error) {
			const classified = classifyTransferError(error);
			if (!classified.retryable || attempt >= Number(job.max_retries || 3)) {
				updateTransferItem(item.id, {
					status: isCancelledError(error) ? TRANSFER_STATUSES.CANCELLED : TRANSFER_STATUSES.FAILED,
					error_code: classified.code,
					error_message: classified.message,
					retry_count: attempt,
				});
				refreshTransferJobProgress(job.id);
				addTransferLog(job.id, {
					itemId: item.id,
					level: isCancelledError(error) ? 'warn' : 'error',
					event: isCancelledError(error) ? 'transfer_item_cancelled' : 'transfer_item_failed',
					message: classified.message,
					context: { code: classified.code, retryable: classified.retryable },
				});
				return;
			}

			attempt += 1;
			updateTransferItem(item.id, {
				retry_count: attempt,
				error_code: classified.code,
				error_message: classified.message,
			});
			addTransferLog(job.id, {
				itemId: item.id,
				level: 'warn',
				event: 'transfer_item_retry',
				message: `Retrying ${item.source_file_name} after a transient transfer error`,
				context: { attempt, code: classified.code },
			});
			await sleep(backoffMs(attempt));
		}
	}
}

function summarizeJobStatus(jobId) {
	const items = listTransferItems(jobId);
	const total = items.length;
	const completed = items.filter((item) => item.status === TRANSFER_STATUSES.COMPLETED).length;
	const skipped = items.filter((item) => item.status === TRANSFER_STATUSES.SKIPPED).length;
	const failed = items.filter((item) => item.status === TRANSFER_STATUSES.FAILED).length;
	const cancelled = items.filter((item) => item.status === TRANSFER_STATUSES.CANCELLED).length;

	if (cancelled) return TRANSFER_STATUSES.CANCELLED;
	if (failed && (completed || skipped)) return TRANSFER_STATUSES.PARTIALLY_COMPLETED;
	if (failed) return TRANSFER_STATUSES.FAILED;
	if (skipped > 0 && completed > 0) return TRANSFER_STATUSES.PARTIALLY_COMPLETED;
	if (skipped === total) return TRANSFER_STATUSES.SKIPPED;
	if (completed === total) return TRANSFER_STATUSES.COMPLETED;
	return TRANSFER_STATUSES.PARTIALLY_COMPLETED;
}

function shouldDeleteSourceAfterMove(jobId) {
	const items = listTransferItems(jobId);
	if (!items.length) return false;
	return items.every((item) => item.status === TRANSFER_STATUSES.COMPLETED);
}

async function deleteSourceAfterMove(job, sourceAdapter) {
	const source = getFileByRemoteId(job.user_id, job.source_account_id, job.source_remote_file_id);
	if (!source) {
		throw createTransferError('source_file_not_found', 'Source file not found before move cleanup');
	}
	await sourceAdapter.deleteFile(source);
	addTransferLog(job.id, {
		event: 'source_deleted_after_move',
		message: `Deleted source item ${job.source_file_name} after verified destination upload`,
	});
}

async function processJob(job) {
	addTransferLog(job.id, { event: 'transfer_started', message: `Transfer ${job.id} started` });

	const sourceAccount = getAccountById(job.user_id, job.source_account_id);
	const destinationAccount = getAccountById(job.user_id, job.destination_account_id);
	if (!sourceAccount || sourceAccount.status !== 'active') {
		throw createTransferError('permission_denied', 'Source account is no longer connected');
	}
	if (!destinationAccount || destinationAccount.status !== 'active') {
		throw createTransferError('permission_denied', 'Destination account is no longer connected');
	}

	const sourceAdapter = createAdapter(sourceAccount);
	const destinationAdapter = createAdapter(destinationAccount);

	let items = await ensureItems(job);

	try {
		await syncAccount(job.user_id, destinationAccount);
	} catch (error) {
		addTransferLog(job.id, {
			level: 'warn',
			event: 'destination_presync_failed',
			message: error.message,
		});
		throw createTransferError(
			'destination_presync_failed',
			error.message || 'Failed to refresh destination metadata before transfer',
		);
	}
	const plannedNamesByPath = new Map();
	const rootOriginalPath = job.source_is_folder
		? normalizeTransferPath(`${job.destination_virtual_path}${items[0]?.destination_name || job.source_file_name}`)
		: null;

	try {
		for (const item of items) {
			if (itemDone(item)) continue;
			assertNotCancelled(job.id);

			const isRootFolder = Boolean(
				job.source_is_folder
				&& item.source_remote_file_id === job.source_remote_file_id,
			);
			const plan = await applyConflictPlan({
				job,
				destinationAdapter,
				item,
				plannedNamesByPath,
				isRootFolder,
			});
			if (plan.action === 'skip') continue;

			if (isRootFolder && rootOriginalPath) {
				const actualRootPath = normalizeTransferPath(`${item.destination_virtual_path}${item.destination_name}`);
				if (actualRootPath !== rootOriginalPath) {
					items = listTransferItems(job.id);
					rewriteChildDestinationPaths(items.filter((candidate) => candidate.id !== item.id), rootOriginalPath, actualRootPath);
				}
			}

				await processItemWithRetry({
					job,
					sourceAdapter,
					destinationAdapter,
					item,
					replaceConflict: plan.replaceConflict,
				});
			}
	} finally {
		try {
			await syncAccount(job.user_id, destinationAccount);
		} catch (error) {
			addTransferLog(job.id, {
				level: 'warn',
				event: 'post_transfer_sync_failed',
				message: error.message,
			});
		}
	}

	const summaryStatus = summarizeJobStatus(job.id);
	if (
		job.mode === 'move'
		&& summaryStatus === TRANSFER_STATUSES.COMPLETED
		&& shouldDeleteSourceAfterMove(job.id)
	) {
		await deleteSourceAfterMove(job, sourceAdapter);
		try {
			await syncAccount(job.user_id, sourceAccount);
		} catch (error) {
			// ignore
		}
	}

	const latest = refreshTransferJobProgress(job.id);
	const finalStatus = summarizeJobStatus(job.id);
	updateTransferJob(job.id, {
		status: finalStatus,
		completed_at: [TRANSFER_STATUSES.COMPLETED, TRANSFER_STATUSES.PARTIALLY_COMPLETED, TRANSFER_STATUSES.SKIPPED].includes(finalStatus) ? new Date().toISOString() : null,
		cancelled_at: finalStatus === TRANSFER_STATUSES.CANCELLED ? new Date().toISOString() : null,
		progress_percentage: finalStatus === TRANSFER_STATUSES.COMPLETED ? 100 : latest.progress_percentage,
		error_code: finalStatus === TRANSFER_STATUSES.COMPLETED ? null : latest.error_code,
		error_message: finalStatus === TRANSFER_STATUSES.COMPLETED ? null : latest.error_message,
	});
	addTransferLog(job.id, { event: 'transfer_finished', message: `Transfer finished with status ${finalStatus}` });
}

async function runOneJob() {
	const job = claimNextQueuedTransferJob();
	if (!job) return false;

	activeCount += 1;
	try {
		await processJob(job);
	} catch (error) {
		const classified = classifyTransferError(error);
		updateTransferJob(job.id, {
			status: isCancelledError(error) ? TRANSFER_STATUSES.CANCELLED : TRANSFER_STATUSES.FAILED,
			cancelled_at: isCancelledError(error) ? new Date().toISOString() : null,
			error_code: classified.code,
			error_message: classified.message,
		});
		addTransferLog(job.id, {
			level: isCancelledError(error) ? 'warn' : 'error',
			event: isCancelledError(error) ? 'transfer_cancelled' : 'transfer_failed',
			message: classified.message,
			context: { code: classified.code },
		});
	} finally {
		activeCount -= 1;
	}

	return true;
}

async function drainQueue() {
	if (env.transferWorkerDisabled) return;

	while (activeCount < Math.max(1, env.transferWorkerConcurrency)) {
		const claimed = await runOneJob();
		if (!claimed) break;
	}
}

export function wakeCloudTransferWorker() {
	if (env.transferWorkerDisabled) return;
	if (wakeTimer) return;
	wakeTimer = setTimeout(() => {
		wakeTimer = null;
		drainQueue().catch((error) => {
			console.error('Cloud transfer worker failed:', error.message);
		});
	}, 25);
}

export function startCloudTransferWorker() {
	if (started || env.transferWorkerDisabled) return;
	started = true;
	recoverInterruptedTransferJobs();
	wakeCloudTransferWorker();
	setInterval(wakeCloudTransferWorker, 2000).unref?.();
}
