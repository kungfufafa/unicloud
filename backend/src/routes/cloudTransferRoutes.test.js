import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function loadIsolatedApp() {
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unicloud-transfer-'));
	process.env.UNICLOUD_DB_PATH = path.join(tempDir, 'test.db');
	process.env.UNICLOUD_SECRET_HALF = 'test-secret-half';
	delete process.env.OMNICLOUD_SECRET_HALF;
	process.env.APP_MODE = 'local';
	process.env.UNICLOUD_DISABLE_TRANSFER_WORKER = '1';
	vi.resetModules();

	const database = await import('../config/database.js');
	const { createApp } = await import('../app.js');
	const { createFileMetadata } = await import('../services/fileService.js');
	const { upsertCloudAccount } = await import('../services/accountService.js');

	return {
		app: createApp(),
		db: database.db,
		tempDir,
		createFileMetadata,
		upsertCloudAccount,
		userId: database.LOCAL_USER_ID,
	};
}

describe('cloud transfer routes', () => {
	let context;

	beforeEach(async () => {
		context = await loadIsolatedApp();
	});

	afterEach(() => {
		context.db.close();
		fs.rmSync(context.tempDir, { recursive: true, force: true });
		delete process.env.UNICLOUD_DB_PATH;
		delete process.env.UNICLOUD_SECRET_HALF;
		delete process.env.OMNICLOUD_SECRET_HALF;
		delete process.env.UNICLOUD_DISABLE_TRANSFER_WORKER;
		vi.resetModules();
	});

	it('creates and lists a user-owned transfer job', async () => {
		const sourceAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'source-account',
			email: 'source@example.com',
			provider: 's3',
			credentials: { provider: 's3', accessKeyId: 'a', secretAccessKey: 'b', bucket: 'source' },
			total_space: 100000,
			used_space: 10,
			status: 'active',
		});
		const destinationAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'destination-account',
			email: 'destination@example.com',
			provider: 's3',
			credentials: { provider: 's3', accessKeyId: 'a', secretAccessKey: 'b', bucket: 'destination' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		const sourceFile = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'invoice.pdf',
			is_folder: false,
			size: 42,
			mime_type: 'application/pdf',
			cloud_account_id: sourceAccount.id,
			remote_file_id: 'remote-invoice',
		});

		const createResponse = await request(context.app)
			.post('/api/cloud-transfers')
			.send({
				source_file_id: sourceFile.id,
				destination_account_id: destinationAccount.id,
				destination_virtual_path: '/Backups/',
				mode: 'copy',
				conflict_strategy: 'keep_both',
			})
			.expect(201);

		expect(createResponse.body.data).toMatchObject({
			mode: 'copy',
			status: 'queued',
			source_file_id: sourceFile.id,
			destination_account_id: destinationAccount.id,
		});

		const listResponse = await request(context.app).get('/api/cloud-transfers').expect(200);
		expect(listResponse.body.data).toHaveLength(1);
		expect(listResponse.body.data[0].id).toBe(createResponse.body.data.id);
	});

	it('rejects transfers to accounts the user does not own', async () => {
		const sourceAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'owned-source',
			email: 'source@example.com',
			provider: 's3',
			credentials: { provider: 's3', accessKeyId: 'a', secretAccessKey: 'b', bucket: 'source' },
			total_space: 100000,
			used_space: 10,
			status: 'active',
		});
		context.db.prepare(`
			INSERT INTO users (id, email, password_hash, is_local)
			VALUES (?, ?, '', 0)
		`).run('other-user', 'other@example.com');
		context.upsertCloudAccount({
			userId: 'other-user',
			id: 'other-destination',
			email: 'other@example.com',
			provider: 's3',
			credentials: { provider: 's3', accessKeyId: 'a', secretAccessKey: 'b', bucket: 'other' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		const sourceFile = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'invoice.pdf',
			is_folder: false,
			size: 42,
			mime_type: 'application/pdf',
			cloud_account_id: sourceAccount.id,
			remote_file_id: 'remote-invoice',
		});

		await request(context.app)
			.post('/api/cloud-transfers')
			.send({
				source_file_id: sourceFile.id,
				destination_account_id: 'other-destination',
				mode: 'copy',
				conflict_strategy: 'keep_both',
			})
			.expect(404);
	});

	it('rejects transfers when account credentials cannot be decrypted', async () => {
		context.db.prepare(`
			INSERT INTO cloud_accounts (
				id, user_id, email, provider, encrypted_credentials, total_space, used_space, status
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		`).run(
			'broken-source',
			context.userId,
			'broken@example.com',
			's3',
			'not-decryptable',
			100000,
			10,
			'active',
		);
		const destinationAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'destination-account',
			email: 'destination@example.com',
			provider: 's3',
			credentials: { provider: 's3', accessKeyId: 'a', secretAccessKey: 'b', bucket: 'destination' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		const sourceFile = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'invoice.pdf',
			is_folder: false,
			size: 42,
			mime_type: 'application/pdf',
			cloud_account_id: 'broken-source',
			remote_file_id: 'remote-invoice',
		});

		const response = await request(context.app)
			.post('/api/cloud-transfers')
			.send({
				source_file_id: sourceFile.id,
				destination_account_id: destinationAccount.id,
				mode: 'copy',
				conflict_strategy: 'keep_both',
			})
			.expect(409);

		expect(response.body.error).toBe('Source account credentials cannot be opened. Reconnect this cloud account before transferring files.');
		const account = context.db.prepare('SELECT status FROM cloud_accounts WHERE id = ?').get('broken-source');
		expect(account.status).toBe('invalid_token');
	});

	it.each(['copy', 'backup'])('rejects %s self-replace transfers before the worker can delete the source', async (mode) => {
		const account = context.upsertCloudAccount({
			userId: context.userId,
			id: `self-${mode}-account`,
			email: `${mode}@example.com`,
			provider: 's3',
			credentials: { provider: 's3', accessKeyId: 'a', secretAccessKey: 'b', bucket: mode },
			total_space: 100000,
			used_space: 10,
			status: 'active',
		});
		const sourceFile = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'invoice.pdf',
			is_folder: false,
			size: 42,
			mime_type: 'application/pdf',
			cloud_account_id: account.id,
			remote_file_id: `remote-${mode}-invoice`,
		});

		const response = await request(context.app)
			.post('/api/cloud-transfers')
			.send({
				source_file_id: sourceFile.id,
				destination_account_id: account.id,
				destination_virtual_path: '/',
				mode,
				conflict_strategy: 'replace',
			})
			.expect(400);

		expect(response.body.error).toBe('self_replace_not_allowed');
	});

	it('rejects move transfers to the same account, folder, and file name as an invalid no-op', async () => {
		const account = context.upsertCloudAccount({
			userId: context.userId,
			id: 'self-move-account',
			email: 'move@example.com',
			provider: 's3',
			credentials: { provider: 's3', accessKeyId: 'a', secretAccessKey: 'b', bucket: 'move' },
			total_space: 100000,
			used_space: 10,
			status: 'active',
		});
		const sourceFile = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'invoice.pdf',
			is_folder: false,
			size: 42,
			mime_type: 'application/pdf',
			cloud_account_id: account.id,
			remote_file_id: 'remote-move-invoice',
		});

		const response = await request(context.app)
			.post('/api/cloud-transfers')
			.send({
				source_file_id: sourceFile.id,
				destination_account_id: account.id,
				destination_virtual_path: '/',
				mode: 'move',
				conflict_strategy: 'keep_both',
			})
			.expect(400);

		expect(response.body.error).toBe('self_move_not_allowed');
	});

	it('rejects same-account folder moves into their own subtree', async () => {
		const account = context.upsertCloudAccount({
			userId: context.userId,
			id: 'subtree-move-account',
			email: 'subtree@example.com',
			provider: 's3',
			credentials: { provider: 's3', accessKeyId: 'a', secretAccessKey: 'b', bucket: 'subtree' },
			total_space: 100000,
			used_space: 10,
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
			remote_file_id: 'remote-photos-folder',
		});

		const response = await request(context.app)
			.post('/api/cloud-transfers')
			.send({
				source_file_id: sourceFolder.id,
				destination_account_id: account.id,
				destination_virtual_path: '/Photos/Sub/',
				mode: 'move',
				conflict_strategy: 'keep_both',
			})
			.expect(400);

		expect(response.body.error).toBe('cannot_move_folder_into_own_subtree');
	});
});
