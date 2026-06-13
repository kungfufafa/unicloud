import dotenv from 'dotenv';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultBackendDir = path.resolve(__dirname, '..');

const appMode = process.env.APP_MODE === 'hosted' ? 'hosted' : 'local';
const defaultCorsOrigins = [
	'http://localhost:5173',
	'http://localhost:5174',
	'http://127.0.0.1:5173',
	'http://127.0.0.1:5174',
];

function parseCorsOrigins(value) {
	return String(value || defaultCorsOrigins.join(','))
		.split(',')
		.map((origin) => origin.trim())
		.filter(Boolean);
}

function resolveEncryptionSecretHalf() {
	if (process.env.UNICLOUD_SECRET_HALF) {
		return process.env.UNICLOUD_SECRET_HALF;
	}

	if (process.env.OMNICLOUD_SECRET_HALF) {
		console.warn('UNICLOUD_SECRET_HALF is not set; using legacy OMNICLOUD_SECRET_HALF fallback. Rename the variable when possible.');
		return process.env.OMNICLOUD_SECRET_HALF;
	}

	if (process.env.VITEST) {
		return 'unicloud-vitest-secret-half';
	}

	throw new Error('UNICLOUD_SECRET_HALF is required to derive the local encryption key. Set UNICLOUD_SECRET_HALF or legacy OMNICLOUD_SECRET_HALF before starting Unicloud.');
}

const machineFingerprint = crypto
	.createHash('sha256')
	.update(`${os.hostname()}|${os.platform()}|${os.arch()}`)
	.digest('hex');

const envHalf = resolveEncryptionSecretHalf();
const derivedKeyMaterial = `${envHalf}:${machineFingerprint}`;
const encryptionKey = crypto.createHash('sha256').update(derivedKeyMaterial).digest();

export function resolveDatabasePath(options = {}) {
	const backendDir = options.backendDir || defaultBackendDir;

	if (process.env.UNICLOUD_DB_PATH) {
		return {
			path: path.resolve(process.env.UNICLOUD_DB_PATH),
			reason: 'env',
		};
	}

	const unicloudPath = path.join(backendDir, 'unicloud.db');
	const omnicloudPath = path.join(backendDir, 'omnicloud.db');

	if (fs.existsSync(unicloudPath)) {
		return { path: unicloudPath, reason: 'default' };
	}
	if (fs.existsSync(omnicloudPath)) {
		return { path: omnicloudPath, reason: 'legacy' };
	}
	return { path: unicloudPath, reason: 'new' };
}

const resolvedDatabase = resolveDatabasePath();

export const env = {
	port: Number(process.env.PORT || 8787),
	appMode,
	databasePath: resolvedDatabase.path,
	databasePathReason: resolvedDatabase.reason,
	corsOrigin: process.env.CORS_ORIGIN || defaultCorsOrigins[0],
	corsOrigins: parseCorsOrigins(process.env.CORS_ORIGIN),
	syncIntervalMinutes: Number(process.env.SYNC_INTERVAL_MINUTES || 5),
	transferWorkerDisabled: process.env.UNICLOUD_DISABLE_TRANSFER_WORKER === '1',
	transferWorkerConcurrency: Number(process.env.UNICLOUD_TRANSFER_CONCURRENCY || 2),
	transferMaxRetries: Number(process.env.UNICLOUD_TRANSFER_MAX_RETRIES || 3),
	pcloudTransferMemoryLimitBytes: Number(process.env.UNICLOUD_PCLOUD_TRANSFER_MEMORY_LIMIT_BYTES || 512 * 1024 * 1024),
	authCookieName: process.env.AUTH_COOKIE_NAME || 'unicloud_session',
	authSessionTtlHours: Number(process.env.AUTH_SESSION_TTL_HOURS || 24 * 14),
	authSecret: process.env.AUTH_SECRET || envHalf,
	encryptionKey,
	frontendUrl: process.env.FRONTEND_URL || process.env.CORS_ORIGIN || 'http://localhost:5173',
	googleClientId: process.env.GOOGLE_CLIENT_ID || '',
	googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
	googleRedirectUri:
		process.env.GOOGLE_REDIRECT_URI || 'http://localhost:8787/api/accounts/google/callback',
	onedriveClientId: process.env.ONEDRIVE_CLIENT_ID || '',
	onedriveClientSecret: process.env.ONEDRIVE_CLIENT_SECRET || '',
	onedriveTenantId: process.env.ONEDRIVE_TENANT_ID || 'common',
	onedriveRedirectUri:
		process.env.ONEDRIVE_REDIRECT_URI || 'http://localhost:8787/api/accounts/onedrive/callback',
	dropboxClientId: process.env.DROPBOX_CLIENT_ID || '',
	dropboxClientSecret: process.env.DROPBOX_CLIENT_SECRET || '',
	dropboxRedirectUri:
		process.env.DROPBOX_REDIRECT_URI || 'http://localhost:8787/api/accounts/dropbox/callback',
	yandexClientId: process.env.YANDEX_CLIENT_ID || '',
	yandexClientSecret: process.env.YANDEX_CLIENT_SECRET || '',
	yandexRedirectUri:
		process.env.YANDEX_REDIRECT_URI || 'http://localhost:8787/api/accounts/yandex/callback',
};

export function redactEnv() {
	return {
		port: env.port,
		appMode: env.appMode,
		corsOrigin: env.corsOrigin,
		corsOrigins: env.corsOrigins,
		syncIntervalMinutes: env.syncIntervalMinutes,
		authCookieName: env.authCookieName,
		authSessionTtlHours: env.authSessionTtlHours,
		frontendUrl: env.frontendUrl,
		googleClientId: env.googleClientId ? '[configured]' : '[missing]',
		googleRedirectUri: env.googleRedirectUri,
		onedriveClientId: env.onedriveClientId ? '[configured]' : '[missing]',
		onedriveTenantId: env.onedriveTenantId,
		onedriveRedirectUri: env.onedriveRedirectUri,
		dropboxClientId: env.dropboxClientId ? '[configured]' : '[missing]',
		dropboxRedirectUri: env.dropboxRedirectUri,
		yandexClientId: env.yandexClientId ? '[configured]' : '[missing]',
		yandexRedirectUri: env.yandexRedirectUri,
	};
}
