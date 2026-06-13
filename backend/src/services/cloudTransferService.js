import { env } from '../config/env.js';
import { assertAccountCredentialsReadable, getAccountById } from './accountService.js';
import { getFileById, normalizePath } from './fileService.js';
import {
	createTransferJob,
	getTransferJobDetail,
	listTransferJobs,
	requestTransferCancellation,
	retryTransferJob,
} from './cloudTransferRepository.js';
import { CONFLICT_STRATEGIES, TRANSFER_MODES, TRANSFER_STATUSES } from './cloudTransferErrors.js';

function httpError(message, status = 400) {
	const error = new Error(message);
	error.status = status;
	return error;
}

function assertChoice(value, choices, message) {
	if (!choices.has(value)) {
		throw httpError(message, 400);
	}
}

function destinationFromBody(userId, destinationAccount, body = {}) {
	const destinationVirtualPath = normalizePath(body.destination_virtual_path || '/');
	const folderId = body.destination_folder_id || null;

	if (!folderId) {
		return {
			destination_folder_id: null,
			destination_remote_parent_id: body.destination_remote_parent_id || null,
			destination_virtual_path: destinationVirtualPath,
		};
	}

	const folder = getFileById(userId, folderId);
	if (!folder || folder.cloud_account_id !== destinationAccount.id || !folder.is_folder) {
		throw httpError('Destination folder not found', 404);
	}

	return {
		destination_folder_id: folder.id,
		destination_remote_parent_id: folder.remote_file_id,
		destination_virtual_path: normalizePath(`${normalizePath(folder.virtual_path)}${folder.file_name}`),
	};
}

function effectiveDestinationName(source, conflictStrategy, destinationName) {
	return conflictStrategy === 'rename' && destinationName
		? destinationName
		: source.file_name;
}

function isSameDestinationTarget(source, destinationAccount, destination, targetName) {
	return source.cloud_account_id === destinationAccount.id
		&& normalizePath(source.virtual_path) === normalizePath(destination.destination_virtual_path)
		&& source.file_name === targetName;
}

function sourceFolderFullPath(source) {
	return normalizePath(`${normalizePath(source.virtual_path)}${source.file_name}`);
}

function destinationFolderFullPath(destination, targetName) {
	return normalizePath(`${normalizePath(destination.destination_virtual_path)}${targetName}`);
}

function isDestinationInsideSourceSubtree(sourceFolderPath, destinationFolderPath) {
	return destinationFolderPath === sourceFolderPath
		|| destinationFolderPath.startsWith(sourceFolderPath);
}

export function createCloudTransfer(userId, body = {}) {
	const mode = body.mode || 'copy';
	const conflictStrategy = body.conflict_strategy || 'keep_both';
	const destinationName = String(body.destination_name || '').trim();

	assertChoice(mode, TRANSFER_MODES, 'Invalid transfer mode');
	assertChoice(conflictStrategy, CONFLICT_STRATEGIES, 'Invalid conflict strategy');

	if (conflictStrategy === 'rename' && !destinationName) {
		throw httpError('destination_name is required when conflict_strategy is rename', 400);
	}

	const source = getFileById(userId, body.source_file_id);
	if (!source) {
		throw httpError('Source file not found', 404);
	}

	const sourceAccount = getAccountById(userId, source.cloud_account_id);
	if (!sourceAccount) {
		throw httpError('Source account not found', 404);
	}
	if (sourceAccount.status !== 'active') {
		throw httpError('Source account needs to be reconnected before transfer', 409);
	}
	assertAccountCredentialsReadable(userId, sourceAccount, 'Source');

	const destinationAccount = getAccountById(userId, body.destination_account_id);
	if (!destinationAccount) {
		throw httpError('Destination account not found', 404);
	}
	if (destinationAccount.status !== 'active') {
		throw httpError('Destination account needs to be reconnected before transfer', 409);
	}
	assertAccountCredentialsReadable(userId, destinationAccount, 'Destination');

	const destination = destinationFromBody(userId, destinationAccount, body);
	const targetName = effectiveDestinationName(source, conflictStrategy, destinationName);
	const sameDestinationTarget = isSameDestinationTarget(source, destinationAccount, destination, targetName);
	if (mode === 'move' && sameDestinationTarget) {
		throw httpError('self_move_not_allowed', 400);
	}
	if (
		mode === 'move'
		&& source.is_folder
		&& source.cloud_account_id === destinationAccount.id
		&& isDestinationInsideSourceSubtree(
			sourceFolderFullPath(source),
			destinationFolderFullPath(destination, targetName),
		)
	) {
		throw httpError('cannot_move_folder_into_own_subtree', 400);
	}
	if (conflictStrategy === 'replace' && sameDestinationTarget) {
		throw httpError('self_replace_not_allowed', 400);
	}

	const job = createTransferJob({
		user_id: userId,
		mode,
		status: TRANSFER_STATUSES.QUEUED,
		conflict_strategy: conflictStrategy,
		source_account_id: sourceAccount.id,
		source_provider: sourceAccount.provider,
		source_file_id: source.id,
		source_remote_file_id: source.remote_file_id,
		source_virtual_path: normalizePath(source.virtual_path),
		source_file_name: source.file_name,
		source_is_folder: Boolean(source.is_folder),
		source_size: Number(source.size || 0),
		source_mime_type: source.mime_type || null,
		destination_account_id: destinationAccount.id,
		destination_provider: destinationAccount.provider,
		destination_folder_id: destination.destination_folder_id,
		destination_remote_parent_id: destination.destination_remote_parent_id,
		destination_virtual_path: destination.destination_virtual_path,
		destination_name: destinationName || null,
		total_items: 0,
		total_bytes: Number(source.size || 0),
		max_retries: env.transferMaxRetries,
	});

	return job;
}

export function listCloudTransfers(userId, query = {}) {
	return listTransferJobs(userId, {
		status: query.status || null,
		limit: query.limit,
		offset: query.offset,
	});
}

export function getCloudTransfer(userId, id) {
	return getTransferJobDetail(userId, id);
}

export function retryCloudTransfer(userId, id) {
	return retryTransferJob(userId, id);
}

export function cancelCloudTransfer(userId, id) {
	return requestTransferCancellation(userId, id);
}
