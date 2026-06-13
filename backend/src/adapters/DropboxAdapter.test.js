import { Readable } from 'stream';
import { describe, expect, it, vi } from 'vitest';
import { DropboxAdapter } from './DropboxAdapter.js';

describe('DropboxAdapter uploadStream', () => {
	it('uses simple upload for small files (<=150MB)', async () => {
		const contentMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({
				id: 'db-file-id',
				name: 'note.txt',
				size: 11,
				path_lower: '/note.txt',
			}),
		});

		class TestDropboxAdapter extends DropboxAdapter {
			async ensureRemotePath() {
				return '/';
			}
			async content(path, options) {
				return contentMock(path, options);
			}
		}

		const adapter = new TestDropboxAdapter({ encrypted_credentials: 'unused' });
		const stream = Readable.from(['hello world']);
		const result = await adapter.uploadStream({
			stream,
			size: 11,
			fileName: 'note.txt',
			mimeType: 'text/plain',
			virtualPath: '/',
			onProgress: vi.fn(),
		});

		expect(contentMock).toHaveBeenCalledWith(
			'/files/upload',
			expect.objectContaining({
				args: expect.objectContaining({
					mode: 'add',
					autorename: false,
				}),
			}),
		);
		expect(result).toMatchObject({
			remoteFileId: 'db-file-id',
			size: 11,
			fileName: 'note.txt',
		});
	});

	it('uses chunked upload session for large files (>150MB)', async () => {
		const contentMock = vi.fn();

		contentMock.mockResolvedValueOnce({
			ok: true,
			json: async () => ({ session_id: 'db-session-12345' }),
		});
		contentMock.mockResolvedValueOnce({
			ok: true,
			text: async () => '',
		});
		contentMock.mockResolvedValueOnce({
			ok: true,
			text: async () => '',
		});
		contentMock.mockResolvedValueOnce({
			ok: true,
			json: async () => ({
				id: 'db-large-file-id',
				name: 'video.mp4',
				size: 200 * 1024 * 1024,
				path_lower: '/video.mp4',
			}),
		});

		class TestDropboxAdapter extends DropboxAdapter {
			async ensureRemotePath() {
				return '/';
			}
			async content(path, options) {
				return contentMock(path, options);
			}
		}

		const adapter = new TestDropboxAdapter({ encrypted_credentials: 'unused' });
		// 8MB stream (simulating 2 chunks in our 4MB threshold)
		const stream = Readable.from([Buffer.alloc(8 * 1024 * 1024)]);
		const result = await adapter.uploadStream({
			stream,
			size: 200 * 1024 * 1024,
			fileName: 'video.mp4',
			mimeType: 'video/mp4',
			virtualPath: '/',
			onProgress: vi.fn(),
		});

		expect(contentMock).toHaveBeenNthCalledWith(1, '/files/upload_session/start', expect.any(Object));
		expect(contentMock).toHaveBeenNthCalledWith(2, '/files/upload_session/append_v2', expect.any(Object));
		expect(contentMock).toHaveBeenNthCalledWith(3, '/files/upload_session/append_v2', expect.any(Object));
		expect(contentMock).toHaveBeenNthCalledWith(4, '/files/upload_session/finish', expect.any(Object));
		expect(result).toMatchObject({
			remoteFileId: 'db-large-file-id',
			fileName: 'video.mp4',
		});
	});

	it('uses overwrite mode only when explicitly requested', async () => {
		const contentMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({
				id: 'db-overwrite-id',
				name: 'note.txt',
				size: 11,
				path_lower: '/note.txt',
			}),
		});

		class TestDropboxAdapter extends DropboxAdapter {
			async ensureRemotePath() {
				return '/';
			}
			async content(path, options) {
				return contentMock(path, options);
			}
		}

		const adapter = new TestDropboxAdapter({ encrypted_credentials: 'unused' });
		await adapter.uploadStream({
			stream: Readable.from(['hello world']),
			size: 11,
			fileName: 'note.txt',
			mimeType: 'text/plain',
			virtualPath: '/',
			onProgress: vi.fn(),
		}, { mode: 'overwrite' });

		expect(contentMock).toHaveBeenCalledWith(
			'/files/upload',
			expect.objectContaining({
				args: expect.objectContaining({
					mode: 'overwrite',
					autorename: false,
				}),
			}),
		);
	});

	it('uses autorename mode when requested', async () => {
		const contentMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({
				id: 'db-autorename-id',
				name: 'note (1).txt',
				size: 11,
				path_lower: '/note (1).txt',
			}),
		});

		class TestDropboxAdapter extends DropboxAdapter {
			async ensureRemotePath() {
				return '/';
			}
			async content(path, options) {
				return contentMock(path, options);
			}
		}

		const adapter = new TestDropboxAdapter({ encrypted_credentials: 'unused' });
		await adapter.uploadStream({
			stream: Readable.from(['hello world']),
			size: 11,
			fileName: 'note.txt',
			mimeType: 'text/plain',
			virtualPath: '/',
			onProgress: vi.fn(),
		}, { mode: 'autorename' });

		expect(contentMock).toHaveBeenCalledWith(
			'/files/upload',
			expect.objectContaining({
				args: expect.objectContaining({
					mode: 'add',
					autorename: true,
				}),
			}),
		);
	});
});
