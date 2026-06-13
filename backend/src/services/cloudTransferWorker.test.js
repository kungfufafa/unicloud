import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseCloudAdapter } from '../adapters/BaseCloudAdapter.js';

class MemoryTransferAdapter extends BaseCloudAdapter {
	static stores = new Map();

	static store(accountId) {
		if (!this.stores.has(accountId)) {
			this.stores.set(accountId, {
				files: new Map(),
				uploads: [],
				deletes: [],
			});
		}
		return this.stores.get(accountId);
	}

	static reset() {
		this.stores.clear();
	}

	store() {
		return MemoryTransferAdapter.store(this.account.id);
	}

	async fetchStructure() {
		return [...this.store().files.values()].map((file) => ({
			virtual_path: file.virtual_path,
			file_name: file.file_name,
			is_folder: file.is_folder ? 1 : 0,
			size: file.size,
			mime_type: file.mime_type,
			remote_file_id: file.remote_file_id,
			remote_parent_id: file.remote_parent_id || file.virtual_path,
		}));
	}

	async getStorageSummary() {
		const used = [...this.store().files.values()].reduce((sum, file) => sum + Number(file.size || 0), 0);
		return { totalSpace: 1000000, usedSpace: used };
	}

	async createDownloadStream(fileRecord) {
		const file = this.store().files.get(fileRecord.remote_file_id);
		if (!file) throw new Error('source_file_not_found');
		return Readable.from([file.content || '']);
	}

	async uploadStream({ stream, fileName, mimeType, virtualPath, onProgress }) {
		const chunks = [];
		let bytes = 0;
		for await (const chunk of stream) {
			const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			chunks.push(buffer);
			bytes += buffer.length;
			onProgress?.(bytes);
		}
		const remoteFileId = `${this.account.id}:${virtualPath}${fileName}`;
		const record = {
			virtual_path: virtualPath,
			file_name: fileName,
			is_folder: 0,
			size: bytes,
			mime_type: mimeType,
			remote_file_id: remoteFileId,
			content: Buffer.concat(chunks).toString('utf8'),
		};
		this.store().files.set(remoteFileId, record);
		this.store().uploads.push(record);
		return {
			remoteFileId,
			remoteParentId: virtualPath,
			size: bytes,
			fileName,
			mimeType,
		};
	}

	async createFolder({ name, virtualPath }) {
		const remoteFileId = `${this.account.id}:${virtualPath}${name}/`;
		const record = {
			virtual_path: virtualPath,
			file_name: name,
			is_folder: 1,
			size: 0,
			mime_type: null,
			remote_file_id: remoteFileId,
		};
		this.store().files.set(remoteFileId, record);
		return { remoteFileId, remoteParentId: virtualPath, fileName: name };
	}

	async deleteFile(fileRecord) {
		this.store().deletes.push(fileRecord.remote_file_id);
		this.store().files.delete(fileRecord.remote_file_id);
	}

	async renameFile(fileRecord, nextName) {
		const file = this.store().files.get(fileRecord.remote_file_id);
		if (!file) throw new Error('source_file_not_found');
		this.store().files.delete(fileRecord.remote_file_id);
		const updated = {
			...file,
			file_name: nextName,
			remote_file_id: `${this.account.id}:${file.virtual_path}${nextName}`,
		};
		this.store().files.set(updated.remote_file_id, updated);
	}

	async getFileMetadata(fileRecord) {
		return this.getFileDetails(fileRecord);
	}

	async getFileDetails(fileRecord) {
		const file = this.store().files.get(fileRecord.remote_file_id);
		if (!file) throw new Error('source_file_not_found');
		return {
			name: file.file_name,
			file_name: file.file_name,
			size: file.size,
			mime_type: file.mime_type,
			remote_file_id: file.remote_file_id,
			remote_parent_id: file.virtual_path,
		};
	}
}

async function loadTransferContext() {
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unicloud-worker-'));
	process.env.UNICLOUD_DB_PATH = path.join(tempDir, 'test.db');
	process.env.UNICLOUD_SECRET_HALF = 'test-secret-half';
	delete process.env.OMNICLOUD_SECRET_HALF;
	process.env.APP_MODE = 'local';
	delete process.env.UNICLOUD_DISABLE_TRANSFER_WORKER;
	vi.resetModules();

	const database = await import('../config/database.js');
	const { registerAdapterForTest, resetAdapterRegistryForTest } = await import('./adapterRegistry.js');
	const { createCloudTransfer } = await import('./cloudTransferService.js');
	const { getTransferJobDetail } = await import('./cloudTransferRepository.js');
	const { wakeCloudTransferWorker } = await import('./cloudTransferWorker.js');
	const { createFileMetadata } = await import('./fileService.js');
	const { upsertCloudAccount } = await import('./accountService.js');

	registerAdapterForTest('memory', MemoryTransferAdapter);

	return {
		db: database.db,
		tempDir,
		userId: database.LOCAL_USER_ID,
		createCloudTransfer,
		createFileMetadata,
		getTransferJobDetail,
		resetAdapterRegistryForTest,
		upsertCloudAccount,
		wakeCloudTransferWorker,
	};
}

async function waitForTransfer(context, jobId) {
	const deadline = Date.now() + 3000;
	while (Date.now() < deadline) {
		const job = context.getTransferJobDetail(context.userId, jobId);
		if (['completed', 'failed', 'cancelled', 'partially_completed', 'skipped'].includes(job.status)) {
			return job;
		}
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error('Transfer did not finish in time');
}

describe('cloud transfer worker', () => {
	let context;

	beforeEach(async () => {
		MemoryTransferAdapter.reset();
		context = await loadTransferContext();
	});

	afterEach(() => {
		context.resetAdapterRegistryForTest();
		context.db.close();
			fs.rmSync(context.tempDir, { recursive: true, force: true });
			delete process.env.UNICLOUD_DB_PATH;
			delete process.env.UNICLOUD_SECRET_HALF;
			delete process.env.OMNICLOUD_SECRET_HALF;
			vi.resetModules();
		});

	it('copies a file from one account to another without deleting the source', async () => {
		const sourceAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'source-account',
			email: 'source@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		const destinationAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'destination-account',
			email: 'destination@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-source', {
			virtual_path: '/',
			file_name: 'note.txt',
			is_folder: 0,
			size: 11,
			mime_type: 'text/plain',
			remote_file_id: 'remote-source',
			content: 'hello world',
		});
		const sourceFile = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'note.txt',
			is_folder: false,
			size: 11,
			mime_type: 'text/plain',
			cloud_account_id: sourceAccount.id,
			remote_file_id: 'remote-source',
		});

		const job = context.createCloudTransfer(context.userId, {
			source_file_id: sourceFile.id,
			destination_account_id: destinationAccount.id,
			mode: 'copy',
			conflict_strategy: 'keep_both',
		});
		context.wakeCloudTransferWorker();

		const completed = await waitForTransfer(context, job.id);

		expect(completed.status).toBe('completed');
		expect(MemoryTransferAdapter.store(destinationAccount.id).uploads[0]).toMatchObject({
			file_name: 'note.txt',
			content: 'hello world',
		});
		expect(MemoryTransferAdapter.store(sourceAccount.id).deletes).toEqual([]);
	});

	it('moves a file only after the destination upload completes', async () => {
		const sourceAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'move-source',
			email: 'source@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		const destinationAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'move-destination',
			email: 'destination@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-move-source', {
			virtual_path: '/',
			file_name: 'move.txt',
			is_folder: 0,
			size: 4,
			mime_type: 'text/plain',
			remote_file_id: 'remote-move-source',
			content: 'move',
		});
		const sourceFile = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'move.txt',
			is_folder: false,
			size: 4,
			mime_type: 'text/plain',
			cloud_account_id: sourceAccount.id,
			remote_file_id: 'remote-move-source',
		});

		const job = context.createCloudTransfer(context.userId, {
			source_file_id: sourceFile.id,
			destination_account_id: destinationAccount.id,
			mode: 'move',
			conflict_strategy: 'keep_both',
		});
		context.wakeCloudTransferWorker();

		const completed = await waitForTransfer(context, job.id);

		expect(completed.status).toBe('completed');
		expect(MemoryTransferAdapter.store(destinationAccount.id).uploads).toHaveLength(1);
		expect(MemoryTransferAdapter.store(sourceAccount.id).deletes).toEqual(['remote-move-source']);
	});

	it('destroys the download stream on upload failure to prevent connection leaks', async () => {
		const sourceAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'leak-source',
			email: 'source@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		const destinationAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'leak-destination',
			email: 'destination@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});

		MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-leak-source', {
			virtual_path: '/',
			file_name: 'leak.txt',
			is_folder: 0,
			size: 4,
			mime_type: 'text/plain',
			remote_file_id: 'remote-leak-source',
			content: 'leak',
		});

		const sourceFile = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'leak.txt',
			is_folder: false,
			size: 4,
			mime_type: 'text/plain',
			cloud_account_id: sourceAccount.id,
			remote_file_id: 'remote-leak-source',
		});

		const uploadSpy = vi.spyOn(MemoryTransferAdapter.prototype, 'uploadStream')
			.mockRejectedValue(new Error('simulated upload failure'));

		let streamDestroyed = false;
		const downloadSpy = vi.spyOn(MemoryTransferAdapter.prototype, 'createDownloadStream')
			.mockImplementation(async () => {
				const stream = Readable.from(['leak']);
				const originalDestroy = stream.destroy;
				stream.destroy = function(...args) {
					streamDestroyed = true;
					return originalDestroy.apply(this, args);
				};
				return stream;
			});

		const job = context.createCloudTransfer(context.userId, {
			source_file_id: sourceFile.id,
			destination_account_id: destinationAccount.id,
			mode: 'copy',
			conflict_strategy: 'keep_both',
		});
		context.wakeCloudTransferWorker();

		const completed = await waitForTransfer(context, job.id);

		expect(completed.status).toBe('failed');
		expect(streamDestroyed).toBe(true);

		uploadSpy.mockRestore();
		downloadSpy.mockRestore();
	});

	it('syncs destination account and preserves metadata even if the transfer job fails', async () => {
		const sourceAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'sync-fail-source',
			email: 'source@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		const destinationAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'sync-fail-destination',
			email: 'destination@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});

		MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-folder', {
			virtual_path: '/',
			file_name: 'docs',
			is_folder: 1,
			remote_file_id: 'remote-folder',
		});
		MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-file1', {
			virtual_path: '/docs/',
			file_name: 'a.txt',
			is_folder: 0,
			size: 5,
			mime_type: 'text/plain',
			remote_file_id: 'remote-file1',
			content: 'aaaaa',
		});
		MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-file2', {
			virtual_path: '/docs/',
			file_name: 'b.txt',
			is_folder: 0,
			size: 5,
			mime_type: 'text/plain',
			remote_file_id: 'remote-file2',
			content: 'bbbbb',
		});

		const sourceFolder = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'docs',
			is_folder: true,
			size: 0,
			mime_type: null,
			cloud_account_id: sourceAccount.id,
			remote_file_id: 'remote-folder',
		});
		context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/docs/',
			file_name: 'a.txt',
			is_folder: false,
			size: 5,
			mime_type: 'text/plain',
			cloud_account_id: sourceAccount.id,
			remote_file_id: 'remote-file1',
		});
		context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/docs/',
			file_name: 'b.txt',
			is_folder: false,
			size: 5,
			mime_type: 'text/plain',
			cloud_account_id: sourceAccount.id,
			remote_file_id: 'remote-file2',
		});

		const originalUpload = MemoryTransferAdapter.prototype.uploadStream;
		const uploadSpy = vi.spyOn(MemoryTransferAdapter.prototype, 'uploadStream')
			.mockImplementation(async function(args) {
				if (args.fileName === 'b.txt') {
					throw new Error('simulated failure for b.txt');
				}
				return originalUpload.call(this, args);
			});

		const job = context.createCloudTransfer(context.userId, {
			source_file_id: sourceFolder.id,
			destination_account_id: destinationAccount.id,
			mode: 'copy',
			conflict_strategy: 'keep_both',
		});
		context.wakeCloudTransferWorker();

		const completed = await waitForTransfer(context, job.id);

		expect(completed.status).toBe('partially_completed');

		const destUploads = MemoryTransferAdapter.store(destinationAccount.id).uploads;
		expect(destUploads.map(f => f.file_name)).toContain('a.txt');

		const destFiles = context.db.prepare('SELECT * FROM file_metadata WHERE cloud_account_id = ?').all(destinationAccount.id);
		expect(destFiles.map(f => f.file_name)).toContain('a.txt');
		expect(destFiles.map(f => f.file_name)).toContain('docs');
		expect(destFiles.map(f => f.file_name)).not.toContain('b.txt');

		uploadSpy.mockRestore();
	});

	it('does not delete a replacement conflict when the source stream cannot be opened', async () => {
			const sourceAccount = context.upsertCloudAccount({
				userId: context.userId,
				id: 'replace-open-source',
				email: 'source@example.com',
				provider: 'memory',
				credentials: { provider: 'memory' },
				total_space: 100000,
				used_space: 0,
				status: 'active',
			});
			const destinationAccount = context.upsertCloudAccount({
				userId: context.userId,
				id: 'replace-open-destination',
				email: 'destination@example.com',
				provider: 'memory',
				credentials: { provider: 'memory' },
				total_space: 100000,
				used_space: 0,
				status: 'active',
			});
			MemoryTransferAdapter.store(destinationAccount.id).files.set('remote-existing-dest', {
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: 0,
				size: 3,
				mime_type: 'text/plain',
				remote_file_id: 'remote-existing-dest',
				content: 'old',
			});
			const sourceFile = context.createFileMetadata({
				user_id: context.userId,
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: false,
				size: 11,
				mime_type: 'text/plain',
				cloud_account_id: sourceAccount.id,
				remote_file_id: 'remote-missing-source',
			});
			context.createFileMetadata({
				user_id: context.userId,
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: false,
				size: 3,
				mime_type: 'text/plain',
				cloud_account_id: destinationAccount.id,
				remote_file_id: 'remote-existing-dest',
			});

			const job = context.createCloudTransfer(context.userId, {
				source_file_id: sourceFile.id,
				destination_account_id: destinationAccount.id,
				mode: 'copy',
				conflict_strategy: 'replace',
			});
			context.wakeCloudTransferWorker();

			const completed = await waitForTransfer(context, job.id);

			expect(completed.status).toBe('failed');
			expect(MemoryTransferAdapter.store(destinationAccount.id).deletes).toEqual([]);
			expect(MemoryTransferAdapter.store(destinationAccount.id).files.has('remote-existing-dest')).toBe(true);
		});

		it('replaces a different destination conflict after reading from the source', async () => {
			const sourceAccount = context.upsertCloudAccount({
				userId: context.userId,
				id: 'replace-source',
				email: 'source@example.com',
				provider: 'memory',
				credentials: { provider: 'memory' },
				total_space: 100000,
				used_space: 0,
				status: 'active',
			});
			const destinationAccount = context.upsertCloudAccount({
				userId: context.userId,
				id: 'replace-destination',
				email: 'destination@example.com',
				provider: 'memory',
				credentials: { provider: 'memory' },
				total_space: 100000,
				used_space: 0,
				status: 'active',
			});
			MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-replace-source', {
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: 0,
				size: 11,
				mime_type: 'text/plain',
				remote_file_id: 'remote-replace-source',
				content: 'new content',
			});
			MemoryTransferAdapter.store(destinationAccount.id).files.set('remote-replace-dest', {
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: 0,
				size: 3,
				mime_type: 'text/plain',
				remote_file_id: 'remote-replace-dest',
				content: 'old',
			});
			const sourceFile = context.createFileMetadata({
				user_id: context.userId,
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: false,
				size: 11,
				mime_type: 'text/plain',
				cloud_account_id: sourceAccount.id,
				remote_file_id: 'remote-replace-source',
			});
			context.createFileMetadata({
				user_id: context.userId,
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: false,
				size: 3,
				mime_type: 'text/plain',
				cloud_account_id: destinationAccount.id,
				remote_file_id: 'remote-replace-dest',
			});

			const deleteSpy = vi.spyOn(MemoryTransferAdapter.prototype, 'deleteFile');
			const uploadSpy = vi.spyOn(MemoryTransferAdapter.prototype, 'uploadStream');

			const job = context.createCloudTransfer(context.userId, {
				source_file_id: sourceFile.id,
				destination_account_id: destinationAccount.id,
				mode: 'copy',
				conflict_strategy: 'replace',
			});
			context.wakeCloudTransferWorker();

			const completed = await waitForTransfer(context, job.id);

			expect(completed.status).toBe('completed');
			expect(MemoryTransferAdapter.store(destinationAccount.id).deletes).toEqual(['remote-replace-dest']);
			expect(MemoryTransferAdapter.store(sourceAccount.id).deletes).toEqual([]);
			expect(uploadSpy.mock.invocationCallOrder[0]).toBeLessThan(deleteSpy.mock.invocationCallOrder[0]);
			const finalFile = [...MemoryTransferAdapter.store(destinationAccount.id).files.values()]
				.find((file) => file.file_name === 'note.txt');
			expect(finalFile).toMatchObject({ content: 'new content' });

			uploadSpy.mockRestore();
			deleteSpy.mockRestore();
		});

		it('does not delete a replacement conflict when upload fails', async () => {
			const sourceAccount = context.upsertCloudAccount({
				userId: context.userId,
				id: 'replace-upload-fail-source',
				email: 'source@example.com',
				provider: 'memory',
				credentials: { provider: 'memory' },
				total_space: 100000,
				used_space: 0,
				status: 'active',
			});
			const destinationAccount = context.upsertCloudAccount({
				userId: context.userId,
				id: 'replace-upload-fail-destination',
				email: 'destination@example.com',
				provider: 'memory',
				credentials: { provider: 'memory' },
				total_space: 100000,
				used_space: 0,
				status: 'active',
			});
			MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-replace-upload-source', {
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: 0,
				size: 11,
				mime_type: 'text/plain',
				remote_file_id: 'remote-replace-upload-source',
				content: 'new content',
			});
			MemoryTransferAdapter.store(destinationAccount.id).files.set('remote-replace-upload-dest', {
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: 0,
				size: 3,
				mime_type: 'text/plain',
				remote_file_id: 'remote-replace-upload-dest',
				content: 'old',
			});
			const sourceFile = context.createFileMetadata({
				user_id: context.userId,
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: false,
				size: 11,
				mime_type: 'text/plain',
				cloud_account_id: sourceAccount.id,
				remote_file_id: 'remote-replace-upload-source',
			});
			context.createFileMetadata({
				user_id: context.userId,
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: false,
				size: 3,
				mime_type: 'text/plain',
				cloud_account_id: destinationAccount.id,
				remote_file_id: 'remote-replace-upload-dest',
			});

			const uploadSpy = vi.spyOn(MemoryTransferAdapter.prototype, 'uploadStream')
				.mockRejectedValue(new Error('simulated upload failure'));

			const job = context.createCloudTransfer(context.userId, {
				source_file_id: sourceFile.id,
				destination_account_id: destinationAccount.id,
				mode: 'copy',
				conflict_strategy: 'replace',
			});
			context.wakeCloudTransferWorker();

			const completed = await waitForTransfer(context, job.id);

			expect(completed.status).toBe('failed');
			expect(MemoryTransferAdapter.store(destinationAccount.id).deletes).toEqual([]);
			expect(MemoryTransferAdapter.store(destinationAccount.id).files.get('remote-replace-upload-dest')).toMatchObject({
				content: 'old',
			});

			uploadSpy.mockRestore();
		});

		it('does not delete a replacement conflict when verification fails', async () => {
			const sourceAccount = context.upsertCloudAccount({
				userId: context.userId,
				id: 'replace-verify-fail-source',
				email: 'source@example.com',
				provider: 'memory',
				credentials: { provider: 'memory' },
				total_space: 100000,
				used_space: 0,
				status: 'active',
			});
			const destinationAccount = context.upsertCloudAccount({
				userId: context.userId,
				id: 'replace-verify-fail-destination',
				email: 'destination@example.com',
				provider: 'memory',
				credentials: { provider: 'memory' },
				total_space: 100000,
				used_space: 0,
				status: 'active',
			});
			MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-replace-verify-source', {
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: 0,
				size: 11,
				mime_type: 'text/plain',
				remote_file_id: 'remote-replace-verify-source',
				content: 'new content',
			});
			MemoryTransferAdapter.store(destinationAccount.id).files.set('remote-replace-verify-dest', {
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: 0,
				size: 3,
				mime_type: 'text/plain',
				remote_file_id: 'remote-replace-verify-dest',
				content: 'old',
			});
			const sourceFile = context.createFileMetadata({
				user_id: context.userId,
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: false,
				size: 11,
				mime_type: 'text/plain',
				cloud_account_id: sourceAccount.id,
				remote_file_id: 'remote-replace-verify-source',
			});
			context.createFileMetadata({
				user_id: context.userId,
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: false,
				size: 3,
				mime_type: 'text/plain',
				cloud_account_id: destinationAccount.id,
				remote_file_id: 'remote-replace-verify-dest',
			});

			const metadataSpy = vi.spyOn(MemoryTransferAdapter.prototype, 'getFileMetadata')
				.mockRejectedValue(new Error('Upload verification failed: expected 11 bytes but provider reported 3'));

			const job = context.createCloudTransfer(context.userId, {
				source_file_id: sourceFile.id,
				destination_account_id: destinationAccount.id,
				mode: 'copy',
				conflict_strategy: 'replace',
			});
			context.wakeCloudTransferWorker();

			const completed = await waitForTransfer(context, job.id);

			expect(completed.status).toBe('failed');
			expect(MemoryTransferAdapter.store(destinationAccount.id).deletes).toEqual([]);
			expect(MemoryTransferAdapter.store(destinationAccount.id).files.get('remote-replace-verify-dest')).toMatchObject({
				content: 'old',
			});

			metadataSpy.mockRestore();
		});

		it('completes same-account copy after destination sync refreshes local metadata ids', async () => {
			const account = context.upsertCloudAccount({
				userId: context.userId,
				id: 'same-account',
				email: 'same@example.com',
				provider: 'memory',
				credentials: { provider: 'memory' },
				total_space: 100000,
				used_space: 0,
				status: 'active',
			});
			MemoryTransferAdapter.store(account.id).files.set('remote-same-source', {
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: 0,
				size: 11,
				mime_type: 'text/plain',
				remote_file_id: 'remote-same-source',
				content: 'hello world',
			});
			const sourceFile = context.createFileMetadata({
				user_id: context.userId,
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: false,
				size: 11,
				mime_type: 'text/plain',
				cloud_account_id: account.id,
				remote_file_id: 'remote-same-source',
			});

			const job = context.createCloudTransfer(context.userId, {
				source_file_id: sourceFile.id,
				destination_account_id: account.id,
				destination_virtual_path: '/dest/',
				mode: 'copy',
				conflict_strategy: 'keep_both',
			});

			const { replaceFilesForAccount } = await import('./fileService.js');
			replaceFilesForAccount(context.userId, account.id, [{
				virtual_path: '/',
				file_name: 'note.txt',
				is_folder: 0,
				size: 11,
				mime_type: 'text/plain',
				remote_file_id: 'remote-same-source',
			}]);

			context.wakeCloudTransferWorker();

			const completed = await waitForTransfer(context, job.id);

			expect(completed.status).toBe('completed');
			expect(MemoryTransferAdapter.store(account.id).uploads.some((file) => file.file_name === 'note.txt')).toBe(true);
		});

		it('does not delete the source folder when a folder move skips a conflicting child', async () => {
			const sourceAccount = context.upsertCloudAccount({
				userId: context.userId,
				id: 'move-skip-source',
				email: 'source@example.com',
				provider: 'memory',
				credentials: { provider: 'memory' },
				total_space: 100000,
				used_space: 0,
				status: 'active',
			});
			const destinationAccount = context.upsertCloudAccount({
				userId: context.userId,
				id: 'move-skip-destination',
				email: 'destination@example.com',
				provider: 'memory',
				credentials: { provider: 'memory' },
				total_space: 100000,
				used_space: 0,
				status: 'active',
			});
			MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-move-folder', {
				virtual_path: '/',
				file_name: 'docs',
				is_folder: 1,
				remote_file_id: 'remote-move-folder',
			});
			MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-move-a', {
				virtual_path: '/docs/',
				file_name: 'a.txt',
				is_folder: 0,
				size: 1,
				mime_type: 'text/plain',
				remote_file_id: 'remote-move-a',
				content: 'a',
			});
			MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-move-b', {
				virtual_path: '/docs/',
				file_name: 'b.txt',
				is_folder: 0,
				size: 1,
				mime_type: 'text/plain',
				remote_file_id: 'remote-move-b',
				content: 'b',
			});
			MemoryTransferAdapter.store(destinationAccount.id).files.set('remote-existing-b', {
				virtual_path: '/dest/docs/',
				file_name: 'b.txt',
				is_folder: 0,
				size: 1,
				mime_type: 'text/plain',
				remote_file_id: 'remote-existing-b',
				content: 'existing',
			});
			const sourceFolder = context.createFileMetadata({
				user_id: context.userId,
				virtual_path: '/',
				file_name: 'docs',
				is_folder: true,
				size: 0,
				mime_type: null,
				cloud_account_id: sourceAccount.id,
				remote_file_id: 'remote-move-folder',
			});
			context.createFileMetadata({
				user_id: context.userId,
				virtual_path: '/docs/',
				file_name: 'a.txt',
				is_folder: false,
				size: 1,
				mime_type: 'text/plain',
				cloud_account_id: sourceAccount.id,
				remote_file_id: 'remote-move-a',
			});
			context.createFileMetadata({
				user_id: context.userId,
				virtual_path: '/docs/',
				file_name: 'b.txt',
				is_folder: false,
				size: 1,
				mime_type: 'text/plain',
				cloud_account_id: sourceAccount.id,
				remote_file_id: 'remote-move-b',
			});
			context.createFileMetadata({
				user_id: context.userId,
				virtual_path: '/dest/docs/',
				file_name: 'b.txt',
				is_folder: false,
				size: 1,
				mime_type: 'text/plain',
				cloud_account_id: destinationAccount.id,
				remote_file_id: 'remote-existing-b',
			});

			const job = context.createCloudTransfer(context.userId, {
				source_file_id: sourceFolder.id,
				destination_account_id: destinationAccount.id,
				destination_virtual_path: '/dest/',
				mode: 'move',
				conflict_strategy: 'skip',
			});
			context.wakeCloudTransferWorker();

			const completed = await waitForTransfer(context, job.id);

			expect(completed.status).toBe('partially_completed');
			expect(MemoryTransferAdapter.store(sourceAccount.id).files.has('remote-move-folder')).toBe(true);
			expect(MemoryTransferAdapter.store(sourceAccount.id).deletes).toEqual([]);
	});

	it('fails move mode when destination verification returns not found', async () => {
		const sourceAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'verify-not-found-source',
			email: 'source@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		const destinationAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'verify-not-found-destination',
			email: 'destination@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-verify-not-found', {
			virtual_path: '/',
			file_name: 'note.txt',
			is_folder: 0,
			size: 11,
			mime_type: 'text/plain',
			remote_file_id: 'remote-verify-not-found',
			content: 'hello world',
		});
		const sourceFile = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'note.txt',
			is_folder: false,
			size: 11,
			mime_type: 'text/plain',
			cloud_account_id: sourceAccount.id,
			remote_file_id: 'remote-verify-not-found',
		});

		const metadataSpy = vi.spyOn(MemoryTransferAdapter.prototype, 'getFileMetadata')
			.mockRejectedValue(new Error('file not found'));

		const job = context.createCloudTransfer(context.userId, {
			source_file_id: sourceFile.id,
			destination_account_id: destinationAccount.id,
			mode: 'move',
			conflict_strategy: 'keep_both',
		});
		context.wakeCloudTransferWorker();

		const completed = await waitForTransfer(context, job.id);

		expect(completed.status).toBe('failed');
		expect(MemoryTransferAdapter.store(sourceAccount.id).deletes).toEqual([]);
		expect(MemoryTransferAdapter.store(sourceAccount.id).files.has('remote-verify-not-found')).toBe(true);

		metadataSpy.mockRestore();
	});

	it('skips metadata verification when the adapter declares it unsupported', async () => {
		class NoMetadataVerificationAdapter extends MemoryTransferAdapter {
			getCapabilities() {
				return {
					...super.getCapabilities(),
					metadataVerification: false,
				};
			}

			async getFileMetadata() {
				throw new Error('file not found');
			}
		}

		const { registerAdapterForTest } = await import('./adapterRegistry.js');
		registerAdapterForTest('no-metadata', NoMetadataVerificationAdapter);

		const sourceAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'no-verify-source',
			email: 'source@example.com',
			provider: 'no-metadata',
			credentials: { provider: 'no-metadata' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		const destinationAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'no-verify-destination',
			email: 'destination@example.com',
			provider: 'no-metadata',
			credentials: { provider: 'no-metadata' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		NoMetadataVerificationAdapter.store(sourceAccount.id).files.set('remote-no-verify-source', {
			virtual_path: '/',
			file_name: 'note.txt',
			is_folder: 0,
			size: 11,
			mime_type: 'text/plain',
			remote_file_id: 'remote-no-verify-source',
			content: 'hello world',
		});
		const sourceFile = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'note.txt',
			is_folder: false,
			size: 11,
			mime_type: 'text/plain',
			cloud_account_id: sourceAccount.id,
			remote_file_id: 'remote-no-verify-source',
		});

		const job = context.createCloudTransfer(context.userId, {
			source_file_id: sourceFile.id,
			destination_account_id: destinationAccount.id,
			mode: 'copy',
			conflict_strategy: 'keep_both',
		});
		context.wakeCloudTransferWorker();

		const completed = await waitForTransfer(context, job.id);

		expect(completed.status).toBe('completed');
	});

	it('treats verification_not_supported differently from destination not found', async () => {
		const sourceAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'unsupported-verify-source',
			email: 'source@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		const destinationAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'unsupported-verify-destination',
			email: 'destination@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-unsupported-verify-source', {
			virtual_path: '/',
			file_name: 'note.txt',
			is_folder: 0,
			size: 11,
			mime_type: 'text/plain',
			remote_file_id: 'remote-unsupported-verify-source',
			content: 'hello world',
		});
		const sourceFile = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'note.txt',
			is_folder: false,
			size: 11,
			mime_type: 'text/plain',
			cloud_account_id: sourceAccount.id,
			remote_file_id: 'remote-unsupported-verify-source',
		});

		const metadataSpy = vi.spyOn(MemoryTransferAdapter.prototype, 'getFileMetadata')
			.mockRejectedValueOnce(Object.assign(new Error('verification_not_supported'), { code: 'verification_not_supported' }))
			.mockRejectedValueOnce(new Error('file not found'));

		const supportedJob = context.createCloudTransfer(context.userId, {
			source_file_id: sourceFile.id,
			destination_account_id: destinationAccount.id,
			mode: 'copy',
			conflict_strategy: 'keep_both',
		});
		context.wakeCloudTransferWorker();
		const supportedCompleted = await waitForTransfer(context, supportedJob.id);
		expect(supportedCompleted.status).toBe('completed');

		const failedJob = context.createCloudTransfer(context.userId, {
			source_file_id: sourceFile.id,
			destination_account_id: destinationAccount.id,
			mode: 'move',
			conflict_strategy: 'keep_both',
		});
		context.wakeCloudTransferWorker();
		const failedCompleted = await waitForTransfer(context, failedJob.id);
		expect(failedCompleted.status).toBe('failed');
		expect(MemoryTransferAdapter.store(sourceAccount.id).deletes).toEqual([]);

		metadataSpy.mockRestore();
	});

	it('aborts transfer when destination pre-sync fails and does not upload', async () => {
		const sourceAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'presync-fail-source',
			email: 'source@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		const destinationAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: 'presync-fail-destination',
			email: 'destination@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		MemoryTransferAdapter.store(sourceAccount.id).files.set('remote-presync-source', {
			virtual_path: '/',
			file_name: 'note.txt',
			is_folder: 0,
			size: 11,
			mime_type: 'text/plain',
			remote_file_id: 'remote-presync-source',
			content: 'hello world',
		});
		const sourceFile = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'note.txt',
			is_folder: false,
			size: 11,
			mime_type: 'text/plain',
			cloud_account_id: sourceAccount.id,
			remote_file_id: 'remote-presync-source',
		});

		const syncService = await import('./syncService.js');
		const syncSpy = vi.spyOn(syncService, 'syncAccount')
			.mockRejectedValueOnce(new Error('destination sync failed'));

		const uploadSpy = vi.spyOn(MemoryTransferAdapter.prototype, 'uploadStream');

		const job = context.createCloudTransfer(context.userId, {
			source_file_id: sourceFile.id,
			destination_account_id: destinationAccount.id,
			mode: 'copy',
			conflict_strategy: 'keep_both',
		});
		context.wakeCloudTransferWorker();

		const completed = await waitForTransfer(context, job.id);

		expect(completed.status).toBe('failed');
		expect(completed.error_code).toBe('destination_presync_failed');
		expect(uploadSpy).not.toHaveBeenCalled();

		syncSpy.mockRestore();
		uploadSpy.mockRestore();
	});

	it.each(['keep_both', 'skip', 'rename'])('does not upload on pre-sync failure for %s conflict strategy', async (conflictStrategy) => {
		const sourceAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: `presync-${conflictStrategy}-source`,
			email: 'source@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		const destinationAccount = context.upsertCloudAccount({
			userId: context.userId,
			id: `presync-${conflictStrategy}-destination`,
			email: 'destination@example.com',
			provider: 'memory',
			credentials: { provider: 'memory' },
			total_space: 100000,
			used_space: 0,
			status: 'active',
		});
		MemoryTransferAdapter.store(sourceAccount.id).files.set(`remote-presync-${conflictStrategy}`, {
			virtual_path: '/',
			file_name: 'note.txt',
			is_folder: 0,
			size: 11,
			mime_type: 'text/plain',
			remote_file_id: `remote-presync-${conflictStrategy}`,
			content: 'hello world',
		});
		const sourceFile = context.createFileMetadata({
			user_id: context.userId,
			virtual_path: '/',
			file_name: 'note.txt',
			is_folder: false,
			size: 11,
			mime_type: 'text/plain',
			cloud_account_id: sourceAccount.id,
			remote_file_id: `remote-presync-${conflictStrategy}`,
		});

		const syncService = await import('./syncService.js');
		const syncSpy = vi.spyOn(syncService, 'syncAccount')
			.mockRejectedValueOnce(new Error('destination sync failed'));

		const uploadSpy = vi.spyOn(MemoryTransferAdapter.prototype, 'uploadStream');

		const body = {
			source_file_id: sourceFile.id,
			destination_account_id: destinationAccount.id,
			mode: 'copy',
			conflict_strategy: conflictStrategy,
		};
		if (conflictStrategy === 'rename') {
			body.destination_name = 'renamed-note.txt';
		}

		const job = context.createCloudTransfer(context.userId, body);
		context.wakeCloudTransferWorker();

		const completed = await waitForTransfer(context, job.id);

		expect(completed.status).toBe('failed');
		expect(uploadSpy).not.toHaveBeenCalled();

		syncSpy.mockRestore();
		uploadSpy.mockRestore();
	});
});
