import { normalizePath } from './fileService.js';

const GOOGLE_WORKSPACE_EXPORT_EXTENSIONS = new Map([
	['application/vnd.google-apps.document', '.docx'],
	['application/vnd.google-apps.spreadsheet', '.xlsx'],
	['application/vnd.google-apps.presentation', '.pptx'],
	['application/vnd.google-apps.drawing', '.png'],
]);

function toBooleanFolder(value) {
	return value === true || value === 1 || value === '1';
}

function splitName(fileName) {
	const index = String(fileName || '').lastIndexOf('.');
	if (index <= 0) {
		return { base: fileName, extension: '' };
	}
	return {
		base: fileName.slice(0, index),
		extension: fileName.slice(index),
	};
}

function sourceFolderPath(source) {
	return normalizePath(`${normalizePath(source.virtual_path)}${source.file_name}`);
}

function relativeParentPath(rootPath, record) {
	const parentPath = normalizePath(record.virtual_path);
	if (!parentPath.startsWith(rootPath)) {
		return '';
	}
	return parentPath.slice(rootPath.length);
}

function appendExtensionIfMissing(fileName, extension) {
	if (!extension || String(fileName).toLowerCase().endsWith(extension)) {
		return fileName;
	}
	return `${fileName}${extension}`;
}

function destinationFileName(record, destinationName) {
	const baseName = destinationName || record.file_name;
	const extension = GOOGLE_WORKSPACE_EXPORT_EXTENSIONS.get(record.mime_type);
	return appendExtensionIfMissing(baseName, extension);
}

function toItem(record, destinationVirtualPath, destinationName) {
	const isFolder = toBooleanFolder(record.is_folder);
	const finalName = isFolder ? (destinationName || record.file_name) : destinationFileName(record, destinationName);
	const isExportedWorkspaceFile = !isFolder && GOOGLE_WORKSPACE_EXPORT_EXTENSIONS.has(record.mime_type);

	return {
		status: 'queued',
		item_type: isFolder ? 'folder' : 'file',
		source_file_id: record.id,
		source_remote_file_id: record.remote_file_id,
		source_virtual_path: normalizeTransferPath(record.virtual_path),
		source_file_name: record.file_name,
		source_mime_type: record.mime_type || null,
		source_size: Number(record.size || 0),
		destination_virtual_path: normalizeTransferPath(destinationVirtualPath),
		destination_name: finalName,
		total_bytes: isFolder || isExportedWorkspaceFile ? 0 : Number(record.size || 0),
		transferred_bytes: 0,
	};
}

export function normalizeTransferPath(input = '/') {
	return normalizePath(input);
}

export function generateUniqueName(fileName, existingNames = new Set()) {
	if (!existingNames.has(fileName)) {
		return fileName;
	}

	const { base, extension } = splitName(fileName);
	let copyName = `${base} (copy)${extension}`;
	let counter = 2;

	while (existingNames.has(copyName)) {
		copyName = `${base} (copy ${counter})${extension}`;
		counter += 1;
	}

	return copyName;
}

export function buildDestinationPlan({ desiredName, existingNames = new Set(), conflictStrategy, destinationName = '' }) {
	const targetName = conflictStrategy === 'rename' && destinationName
		? destinationName
		: desiredName;

	if (!existingNames.has(targetName)) {
		return { action: 'upload', fileName: targetName };
	}

	if (conflictStrategy === 'skip') {
		return { action: 'skip', fileName: targetName };
	}

	if (conflictStrategy === 'replace') {
		return { action: 'replace', fileName: targetName };
	}

	if (conflictStrategy === 'rename') {
		return { action: 'upload', fileName: generateUniqueName(targetName, existingNames) };
	}

	return { action: 'upload', fileName: generateUniqueName(targetName, existingNames) };
}

export function buildTransferItems({ source, descendants = [], destinationVirtualPath = '/', destinationName = '' }) {
	const targetRootPath = normalizeTransferPath(destinationVirtualPath);

	if (!toBooleanFolder(source.is_folder)) {
		return [
			toItem(source, targetRootPath, destinationName || source.file_name),
		];
	}

	const rootName = destinationName || source.file_name;
	const rootItem = toItem(source, targetRootPath, rootName);
	const rootSourcePath = sourceFolderPath(source);
	const rootDestinationPath = normalizeTransferPath(`${targetRootPath}${rootName}`);

	const childItems = descendants.map((record) => {
		const relativeParent = relativeParentPath(rootSourcePath, record);
		const destinationPath = normalizeTransferPath(`${rootDestinationPath}${relativeParent}`);
		return toItem(record, destinationPath, record.file_name);
	});

	return [rootItem, ...childItems];
}
