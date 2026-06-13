import crypto from 'crypto';
import os from 'os';
import { afterEach, describe, expect, it, vi } from 'vitest';

function expectedKey(secretHalf) {
	const machineFingerprint = crypto
		.createHash('sha256')
		.update(`${os.hostname()}|${os.platform()}|${os.arch()}`)
		.digest('hex');

	return crypto.createHash('sha256').update(`${secretHalf}:${machineFingerprint}`).digest();
}

async function importEnvWithSecrets({ unicloudSecret, omnicloudSecret } = {}) {
	vi.resetModules();
	if (unicloudSecret === undefined) {
		delete process.env.UNICLOUD_SECRET_HALF;
	} else {
		process.env.UNICLOUD_SECRET_HALF = unicloudSecret;
	}
	if (omnicloudSecret === undefined) {
		delete process.env.OMNICLOUD_SECRET_HALF;
	} else {
		process.env.OMNICLOUD_SECRET_HALF = omnicloudSecret;
	}

	return import('./env.js');
}

describe('env encryption secret resolution', () => {
	afterEach(() => {
		delete process.env.UNICLOUD_SECRET_HALF;
		delete process.env.OMNICLOUD_SECRET_HALF;
		vi.restoreAllMocks();
		vi.resetModules();
	});

	it('uses UNICLOUD_SECRET_HALF for encryption key material', async () => {
		const { env } = await importEnvWithSecrets({ unicloudSecret: 'new-secret' });

		expect(env.encryptionKey.equals(expectedKey('new-secret'))).toBe(true);
	});

	it('uses OMNICLOUD_SECRET_HALF as a legacy fallback without logging the secret', async () => {
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

		const { env } = await importEnvWithSecrets({ omnicloudSecret: 'legacy-secret' });

		expect(env.encryptionKey.equals(expectedKey('legacy-secret'))).toBe(true);
		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy.mock.calls[0].join(' ')).not.toContain('legacy-secret');
	});

	it('prefers UNICLOUD_SECRET_HALF when both secret names exist', async () => {
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

		const { env } = await importEnvWithSecrets({
			unicloudSecret: 'new-secret',
			omnicloudSecret: 'legacy-secret',
		});

		expect(env.encryptionKey.equals(expectedKey('new-secret'))).toBe(true);
		expect(warnSpy).not.toHaveBeenCalled();
	});

	it('fails explicitly when no encryption secret is configured', async () => {
		const originalVitest = process.env.VITEST;
		delete process.env.VITEST;
		try {
			await expect(importEnvWithSecrets()).rejects.toThrow('UNICLOUD_SECRET_HALF is required');
		} finally {
			if (originalVitest === undefined) {
				delete process.env.VITEST;
			} else {
				process.env.VITEST = originalVitest;
			}
		}
	});
});
