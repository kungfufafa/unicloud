import { describe, expect, it } from 'vitest';
import {
	buildDestinationPlan,
	buildTransferItems,
	generateUniqueName,
	normalizeTransferPath,
} from './cloudTransferPlanner.js';

describe('cloud transfer planning', () => {
	it('normalizes destination virtual paths', () => {
		expect(normalizeTransferPath('Projects')).toBe('/Projects/');
		expect(normalizeTransferPath('/')).toBe('/');
		expect(normalizeTransferPath('/Archive')).toBe('/Archive/');
	});

	it('generates keep-both names without losing file extensions', () => {
		const existingNames = new Set(['report.pdf', 'report (copy).pdf']);

		expect(generateUniqueName('report.pdf', existingNames)).toBe('report (copy 2).pdf');
	});

	it('builds one transfer item for a single file', () => {
		const source = {
			id: 'file-1',
			file_name: 'deck.pdf',
			is_folder: 0,
			size: 1200,
			mime_type: 'application/pdf',
			virtual_path: '/',
			remote_file_id: 'remote-file-1',
			cloud_account_id: 'source-account',
		};

		const items = buildTransferItems({
			source,
			descendants: [],
			destinationVirtualPath: '/Backups/',
			destinationName: '',
		});

		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({
			item_type: 'file',
			source_file_id: 'file-1',
			destination_virtual_path: '/Backups/',
			destination_name: 'deck.pdf',
			total_bytes: 1200,
		});
	});

	it('plans Google Workspace files as exported Office files', () => {
		const source = {
			id: 'sheet-1',
			file_name: 'UAT CESA',
			is_folder: 0,
			size: 1024,
			mime_type: 'application/vnd.google-apps.spreadsheet',
			virtual_path: '/',
			remote_file_id: 'remote-sheet-1',
			cloud_account_id: 'source-account',
		};

		const items = buildTransferItems({
			source,
			descendants: [],
			destinationVirtualPath: '/',
			destinationName: '',
		});

		expect(items[0]).toMatchObject({
			destination_name: 'UAT CESA.xlsx',
			source_mime_type: 'application/vnd.google-apps.spreadsheet',
			total_bytes: 0,
		});
	});

	it('builds recursive folder items under the copied folder name', () => {
		const source = {
			id: 'folder-1',
			file_name: 'Photos',
			is_folder: 1,
			size: 0,
			mime_type: null,
			virtual_path: '/',
			remote_file_id: 'remote-folder-1',
			cloud_account_id: 'source-account',
		};
		const descendants = [
			{
				id: 'child-folder',
				file_name: 'Raw',
				is_folder: 1,
				size: 0,
				mime_type: null,
				virtual_path: '/Photos/',
				remote_file_id: 'remote-child-folder',
				cloud_account_id: 'source-account',
			},
			{
				id: 'child-file',
				file_name: 'image.jpg',
				is_folder: 0,
				size: 50,
				mime_type: 'image/jpeg',
				virtual_path: '/Photos/Raw/',
				remote_file_id: 'remote-child-file',
				cloud_account_id: 'source-account',
			},
		];

		const items = buildTransferItems({
			source,
			descendants,
			destinationVirtualPath: '/Archive/',
			destinationName: '',
		});

		expect(items.map((item) => [item.destination_virtual_path, item.destination_name])).toEqual([
			['/Archive/', 'Photos'],
			['/Archive/Photos/', 'Raw'],
			['/Archive/Photos/Raw/', 'image.jpg'],
		]);
	});

	it('applies conflict strategies to destination plans', () => {
		const keepBoth = buildDestinationPlan({
			desiredName: 'deck.pdf',
			existingNames: new Set(['deck.pdf']),
			conflictStrategy: 'keep_both',
		});
		const skipped = buildDestinationPlan({
			desiredName: 'deck.pdf',
			existingNames: new Set(['deck.pdf']),
			conflictStrategy: 'skip',
		});

		expect(keepBoth).toMatchObject({ action: 'upload', fileName: 'deck (copy).pdf' });
		expect(skipped).toMatchObject({ action: 'skip', fileName: 'deck.pdf' });
	});
});
