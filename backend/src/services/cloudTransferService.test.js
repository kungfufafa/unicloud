import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function loadServiceContext() {
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unicloud-transfer-service-'));
	process.env.UNICLOUD_DB_PATH = path.join(tempDir, 'test.db');
	process.env.UNICLOUD_SECRET_HALF = 'test-secret-half';
	delete process.env.OMNICLOUD_SECRET_HALF;
	process.env.APP_MODE = 'local';
	vi.resetModules();

	const database = await import('../config/database.js');
	const { createCloudTransfer } = await import('./cloudTransferService.js');
	const { createFileMetadata } = await import('./fileService.js');
	const { upsertCloudAccount } = await import('./accountService.js');

	return {
		db: database.db,
		tempDir,
		userId: database.LOCAL_USER_ID,
		createCloudTransfer,
		createFileMetadata,
		upsertCloudAccount,
	};
}

describe('cloudTransferService', () => {
	let context;

	beforeEach(async () => {
		context = await loadServiceContext();
	});

	afterEach(() => {
		context.db.close();
		fs.rmSync(context.tempDir, { recursive: true, force: true });
		delete process.env.UNICLOUD_DB_PATH;
		delete process.env.UNICLOUD_SECRET_HALF;
		delete process.env.OMNICLOUD_SECRET_HALF;
		vi.resetModules();
	});

	function setupSameAccountFolderMove(destinationVirtualPath) {
		const account = context.upsertCloudAccount({
			userId: context.userId,
			id: 'same-account-folder',
			email: 'folder@example.com',
			provider: 's3',
			credentials: { provider: 's3', accessKeyId: 'a', secretAccessKey: 'b', bucket: 'folder' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		const sourceFolder = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'Photos',
			is_folder: true,
			size: 0,
			mime_type: null,
			cloud_account_id: account.id,
			remote_file_id: 'remote-photos',
		});

		return {
			account,
			sourceFolder,
			createMove: () => context.createCloudTransfer(context.userId, {
				source_file_id: sourceFolder.id,
				destination_account_id: account.id,
				destination_virtual_path: destinationVirtualPath,
				mode: 'move',
				conflict_strategy: 'keep_both',
			}),
		};
	}

	it('rejects same-account folder move to the exact same path', () => {
		const { createMove } = setupSameAccountFolderMove('/');

		expect(() => createMove()).toThrow('self_move_not_allowed');
	});

	it('rejects same-account folder move into a descendant path', () => {
		const { createMove } = setupSameAccountFolderMove('/Photos/Sub/');

		expect(() => createMove()).toThrow('cannot_move_folder_into_own_subtree');
	});

	it('rejects same-account folder move when destination is inside the source subtree with trailing slashes', () => {
		const { createMove } = setupSameAccountFolderMove('/Photos/');

		expect(() => createMove()).toThrow('cannot_move_folder_into_own_subtree');
	});

	it('allows same-account folder move to a sibling or archive path', () => {
		const { createMove } = setupSameAccountFolderMove('/Archive/');

		expect(() => createMove()).not.toThrow();
	});

	it('allows same-account folder move when destination name differs from the source subtree', () => {
		const account = context.upsertCloudAccount({
			userId: context.userId,
			id: 'same-account-nested',
			email: 'nested@example.com',
			provider: 's3',
			credentials: { provider: 's3', accessKeyId: 'a', secretAccessKey: 'b', bucket: 'nested' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		const sourceFolder = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/Photos/',
			file_name: '2026',
			is_folder: true,
			size: 0,
			mime_type: null,
			cloud_account_id: account.id,
			remote_file_id: 'remote-photos-2026',
		});

		expect(() => context.createCloudTransfer(context.userId, {
			source_file_id: sourceFolder.id,
			destination_account_id: account.id,
			destination_virtual_path: '/Photos-Archive/',
			mode: 'move',
			conflict_strategy: 'keep_both',
		})).not.toThrow();
	});
});
