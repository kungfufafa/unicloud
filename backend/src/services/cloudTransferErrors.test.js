import { describe, expect, it } from 'vitest';
import { classifyTransferError, redactSensitiveText } from './cloudTransferErrors.js';

describe('cloud transfer error handling', () => {
	it('classifies permanent transfer errors without retrying them', () => {
		const error = new Error('permission_denied: destination account cannot write');
		const result = classifyTransferError(error);

		expect(result.retryable).toBe(false);
		expect(result.code).toBe('permission_denied');
	});

	it('classifies network and rate-limit failures as retryable', () => {
		expect(classifyTransferError(new Error('429 too many requests')).retryable).toBe(true);
		expect(classifyTransferError(new Error('ECONNRESET while streaming')).retryable).toBe(true);
	});

	it('classifies unreadable encrypted credentials as a reconnect-required auth error', () => {
		const result = classifyTransferError(new Error('Unsupported state or unable to authenticate data'));

		expect(result.retryable).toBe(false);
		expect(result.code).toBe('authentication_failed');
		expect(result.message).toBe('Cloud account credentials cannot be opened. Reconnect this cloud account before transferring files.');
	});

	it('redacts token-like and secret-like values before logging', () => {
		const message = redactSensitiveText('access_token=abc123 refreshToken: xyz secretAccessKey=hidden Authorization: Bearer real-token');

		expect(message).not.toContain('abc123');
		expect(message).not.toContain('xyz');
		expect(message).not.toContain('hidden');
		expect(message).not.toContain('real-token');
		expect(message).toContain('[redacted]');
	});
});
