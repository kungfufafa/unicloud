import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function importResolvedDatabasePath() {
	vi.resetModules();
	const { resolveDatabasePath } = await import('./env.js');
	return resolveDatabasePath;
}

describe('resolveDatabasePath', () => {
	let tempDir;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unicloud-db-path-'));
		delete process.env.UNICLOUD_DB_PATH;
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
		delete process.env.UNICLOUD_DB_PATH;
		vi.resetModules();
	});

	it('uses UNICLOUD_DB_PATH when set', async () => {
		const overridePath = path.join(tempDir, 'custom.db');
		process.env.UNICLOUD_DB_PATH = overridePath;
		const resolveDatabasePath = await importResolvedDatabasePath();

		expect(resolveDatabasePath({ backendDir: tempDir })).toEqual({
			path: overridePath,
			reason: 'env',
		});
	});

	it('prefers unicloud.db when both legacy and new files exist', async () => {
		fs.writeFileSync(path.join(tempDir, 'unicloud.db'), '');
		fs.writeFileSync(path.join(tempDir, 'omnicloud.db'), '');
		const resolveDatabasePath = await importResolvedDatabasePath();

		expect(resolveDatabasePath({ backendDir: tempDir })).toEqual({
			path: path.join(tempDir, 'unicloud.db'),
			reason: 'default',
		});
	});

	it('falls back to omnicloud.db for existing installs', async () => {
		fs.writeFileSync(path.join(tempDir, 'omnicloud.db'), '');
		const resolveDatabasePath = await importResolvedDatabasePath();

		expect(resolveDatabasePath({ backendDir: tempDir })).toEqual({
			path: path.join(tempDir, 'omnicloud.db'),
			reason: 'legacy',
		});
	});

	it('defaults to unicloud.db for new installs', async () => {
		const resolveDatabasePath = await importResolvedDatabasePath();

		expect(resolveDatabasePath({ backendDir: tempDir })).toEqual({
			path: path.join(tempDir, 'unicloud.db'),
			reason: 'new',
		});
	});
});
