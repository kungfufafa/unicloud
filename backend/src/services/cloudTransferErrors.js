import { isAuthError, isTransientError } from '../utils/providerErrors.js';

export const TRANSFER_STATUSES = Object.freeze({
	PENDING: 'pending',
	QUEUED: 'queued',
	TRANSFERRING: 'transferring',
	COMPLETED: 'completed',
	FAILED: 'failed',
	CANCELLED: 'cancelled',
	PARTIALLY_COMPLETED: 'partially_completed',
	SKIPPED: 'skipped',
});

export const TRANSFER_MODES = new Set(['copy', 'move', 'backup']);
export const CONFLICT_STRATEGIES = new Set(['keep_both', 'skip', 'replace', 'rename']);

const PERMANENT_PATTERNS = [
	['permission_denied', /permission[_\s-]?denied|access denied|forbidden|\b403\b/i],
	['source_file_not_found', /source[_\s-]?file[_\s-]?not[_\s-]?found|item not found|file not found|not_found|\b404\b/i],
	['destination_folder_not_found', /destination[_\s-]?folder[_\s-]?not[_\s-]?found/i],
	['insufficient_storage', /insufficient[_\s-]?storage|not enough space|quota exceeded|storage quota/i],
	['authentication_failed', /unsupported state or unable to authenticate data/i, 'Cloud account credentials cannot be opened. Reconnect this cloud account before transferring files.'],
	['authentication_failed', /authentication failed|invalid token|invalid_token|expired token|reauth/i],
	['self_replace_not_allowed', /self_replace_not_allowed/i],
	['replace_not_supported', /replace_not_supported/i],
	['destination_presync_failed', /destination_presync_failed|conflict_metadata_unavailable/i],
	['transfer_cancelled', /transfer_cancelled|cancelled/i],
];

const SECRET_PATTERNS = [
	/(access_token|accessToken|refresh_token|refreshToken|secretAccessKey|clientSecret|authorization|auth)\s*[:=]\s*Bearer\s+[^,\s]+/gi,
	/(access_token|accessToken|refresh_token|refreshToken|secretAccessKey|clientSecret|auth)\s*[:=]\s*[^,\s]+/gi,
	/(Authorization\s*:\s*Bearer\s+)[^,\s]+/gi,
];

function getErrorMessage(error) {
	if (!error) return '';
	if (typeof error === 'string') return error;
	return error.message || String(error);
}

export function redactSensitiveText(value = '') {
	let redacted = String(value || '');
	for (const pattern of SECRET_PATTERNS) {
		redacted = redacted.replace(pattern, (match, key = '') => {
			if (/Authorization\s*:\s*Bearer/i.test(match)) {
				return 'Authorization: Bearer [redacted]';
			}
			return `${key}=[redacted]`;
		});
	}
	return redacted;
}

export function classifyTransferError(error) {
	const message = getErrorMessage(error);
	const explicitCode = typeof error?.code === 'string' ? error.code : '';
	if (explicitCode) {
		for (const [code, pattern, safeMessage] of PERMANENT_PATTERNS) {
			if (code === explicitCode || pattern.test(explicitCode)) {
				return {
					code,
					retryable: false,
					message: safeMessage || redactSensitiveText(message || code),
				};
			}
		}
	}

	for (const [code, pattern, safeMessage] of PERMANENT_PATTERNS) {
		if (pattern.test(message)) {
			return {
				code,
				retryable: false,
				message: safeMessage || redactSensitiveText(message),
			};
		}
	}

	if (isAuthError(error)) {
		return {
			code: 'authentication_failed',
			retryable: false,
			message: redactSensitiveText(message),
		};
	}

	const retryable = isTransientError(error);
	return {
		code: retryable ? 'transient_provider_error' : 'provider_error',
		retryable,
		message: redactSensitiveText(message || 'Transfer failed'),
	};
}

export function createTransferError(code, message) {
	const error = new Error(message || code);
	error.code = code;
	return error;
}

export function isCancelledError(error) {
	return classifyTransferError(error).code === 'transfer_cancelled';
}
