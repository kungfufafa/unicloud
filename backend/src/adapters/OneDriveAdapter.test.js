import { Readable } from 'stream';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { OneDriveAdapter } from './OneDriveAdapter.js';

const CHUNK_SIZE = 3276800;
const SIMPLE_UPLOAD_LIMIT = 4 * 1024 * 1024;

describe('OneDriveAdapter uploadStream', () => {
	let originalFetch;

	beforeEach(() => {
		originalFetch = global.fetch;
	});

	afterEach(() => {
		global.fetch = originalFetch;
	});

	function createUploadSessionTestAdapter({ graphMock, requestGraphMock } = {}) {
		return class TestOneDriveAdapter extends OneDriveAdapter {
			async ensureRemotePath() {
				return 'parent-folder-id';
			}
			async graph(path, options) {
				return graphMock(path, options);
			}
			async requestGraph(url, options) {
				return requestGraphMock(url, options);
			}
		};
	}

	function createChunkResponse({ size, name = 'video.mp4' }) {
		return {
			ok: true,
			status: 200,
			json: async () => ({
				id: 'onedrive-large-file-id',
				name,
				size,
				parentReference: { id: 'parent-folder-id' },
				file: { mimeType: 'video/mp4' },
			}),
		};
	}

	async function uploadChunkedSize(size) {
		const sessionUrl = 'https://graph.microsoft.com/upload/session/12345';
		const graphMock = vi.fn().mockResolvedValue({ uploadUrl: sessionUrl });
		const fetchMock = vi.fn().mockResolvedValue(createChunkResponse({ size }));
		global.fetch = fetchMock;

		const TestOneDriveAdapter = createUploadSessionTestAdapter({ graphMock });
		const adapter = new TestOneDriveAdapter({ encrypted_credentials: 'unused' });
		const onProgress = vi.fn();
		const result = await adapter.uploadStream({
			stream: Readable.from([Buffer.alloc(size)]),
			size,
			fileName: 'video.mp4',
			mimeType: 'video/mp4',
			virtualPath: '/',
			onProgress,
		});

		return { fetchMock, graphMock, onProgress, result };
	}

	function contentRanges(fetchMock) {
		return fetchMock.mock.calls.map(([, options]) => options.headers['Content-Range']);
	}

	function contentLengths(fetchMock) {
		return fetchMock.mock.calls.map(([, options]) => Number(options.headers['Content-Length']));
	}

	it('uses simple upload for files smaller than the chunked upload limit', async () => {
		const requestGraphMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({
				id: 'onedrive-file-id',
				name: 'note.txt',
				size: 11,
				parentReference: { id: 'parent-folder-id' },
				file: { mimeType: 'text/plain' },
			}),
		});

		const TestOneDriveAdapter = createUploadSessionTestAdapter({ requestGraphMock });

		const adapter = new TestOneDriveAdapter({ encrypted_credentials: 'unused' });
		const stream = Readable.from(['hello world']);
		const result = await adapter.uploadStream({
			stream,
			size: 11,
			fileName: 'note.txt',
			mimeType: 'text/plain',
			virtualPath: '/',
			onProgress: vi.fn(),
		});

		expect(requestGraphMock).toHaveBeenCalled();
		expect(result).toMatchObject({
			remoteFileId: 'onedrive-file-id',
			remoteParentId: 'parent-folder-id',
			size: 11,
			fileName: 'note.txt',
			mimeType: 'text/plain',
		});
	});

	it('uses chunked upload session for files larger than the simple upload limit', async () => {
		const size = SIMPLE_UPLOAD_LIMIT + 1024;
		const { fetchMock, graphMock, result } = await uploadChunkedSize(size);

		expect(graphMock).toHaveBeenCalledWith(
			expect.stringContaining('createUploadSession'),
			expect.any(Object),
		);
		expect(fetchMock).toHaveBeenCalled();
		expect(result).toMatchObject({
			remoteFileId: 'onedrive-large-file-id',
			size,
			fileName: 'video.mp4',
		});
	});

	it('uses simple upload for files exactly equal to the chunk size when below the simple limit', async () => {
		const requestGraphMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({
				id: 'onedrive-file-id',
				name: 'chunk-sized.bin',
				size: CHUNK_SIZE,
				parentReference: { id: 'parent-folder-id' },
				file: { mimeType: 'application/octet-stream' },
			}),
		});
		global.fetch = vi.fn();

		const TestOneDriveAdapter = createUploadSessionTestAdapter({ requestGraphMock });
		const adapter = new TestOneDriveAdapter({ encrypted_credentials: 'unused' });
		const result = await adapter.uploadStream({
			stream: Readable.from([Buffer.alloc(CHUNK_SIZE)]),
			size: CHUNK_SIZE,
			fileName: 'chunk-sized.bin',
			mimeType: 'application/octet-stream',
			virtualPath: '/',
			onProgress: vi.fn(),
		});

		expect(requestGraphMock).toHaveBeenCalled();
		expect(global.fetch).not.toHaveBeenCalled();
		expect(result.size).toBe(CHUNK_SIZE);
	});

	it('does not send a zero-byte final PUT for exact chunk multiples', async () => {
		const size = CHUNK_SIZE * 2;
		const { fetchMock, onProgress, result } = await uploadChunkedSize(size);

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(contentLengths(fetchMock)).toEqual([CHUNK_SIZE, CHUNK_SIZE]);
		expect(contentRanges(fetchMock)).toEqual([
			`bytes 0-${CHUNK_SIZE - 1}/${size}`,
			`bytes ${CHUNK_SIZE}-${size - 1}/${size}`,
		]);
		expect(onProgress).toHaveBeenLastCalledWith(size);
		expect(result.size).toBe(size);
	});

	it('uploads a final partial chunk for non-exact chunk multiples', async () => {
		const remainder = 12345;
		const size = CHUNK_SIZE * 2 + remainder;
		const { fetchMock, onProgress, result } = await uploadChunkedSize(size);

		expect(fetchMock).toHaveBeenCalledTimes(3);
		expect(contentLengths(fetchMock)).toEqual([CHUNK_SIZE, CHUNK_SIZE, remainder]);
		expect(contentRanges(fetchMock).at(-1)).toBe(`bytes ${CHUNK_SIZE * 2}-${size - 1}/${size}`);
		expect(onProgress).toHaveBeenLastCalledWith(size);
		expect(result.size).toBe(size);
	});
});
