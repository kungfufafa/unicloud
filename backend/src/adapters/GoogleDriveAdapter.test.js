import { Readable } from 'stream';
import { describe, expect, it, vi } from 'vitest';
import { GoogleDriveAdapter } from './GoogleDriveAdapter.js';

describe('GoogleDriveAdapter transfer downloads', () => {
	it('exports Google Workspace spreadsheets as XLSX streams', async () => {
		const stream = Readable.from(['xlsx-data']);
		const files = {
			export: vi.fn().mockResolvedValue({
				data: stream,
				headers: { 'content-length': '9' },
			}),
			get: vi.fn(),
		};
		class TestAdapter extends GoogleDriveAdapter {
			async getDriveClient() {
				return { files };
			}
		}

		const adapter = new TestAdapter({ encrypted_credentials: 'unused' });
		const result = await adapter.getDownloadStream({
			remote_file_id: 'sheet-remote-id',
			file_name: 'UAT CESA',
			mime_type: 'application/vnd.google-apps.spreadsheet',
		});

		expect(files.export).toHaveBeenCalledWith(
			{
				fileId: 'sheet-remote-id',
				mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
			},
			{ responseType: 'stream' },
		);
		expect(files.get).not.toHaveBeenCalled();
		expect(result.transferFileName).toBe('UAT CESA.xlsx');
		expect(result.transferMimeType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
		expect(result.transferSize).toBe(9);
	});
});
