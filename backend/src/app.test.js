import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadAppWithEnv(env = {}) {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unicloud-app-'));
		process.env.UNICLOUD_DB_PATH = path.join(tempDir, 'test.db');
		process.env.UNICLOUD_SECRET_HALF = 'test-secret-half';
		delete process.env.OMNICLOUD_SECRET_HALF;
		process.env.APP_MODE = env.APP_MODE || 'local';
		process.env.UNICLOUD_DISABLE_TRANSFER_WORKER = '1';
	if (env.CORS_ORIGIN === undefined) {
		delete process.env.CORS_ORIGIN;
	} else {
		process.env.CORS_ORIGIN = env.CORS_ORIGIN;
	}
	vi.resetModules();

	const database = await import('./config/database.js');
	const { createApp } = await import('./app.js');

	return { app: createApp(), db: database.db, tempDir };
}

describe('app cors', () => {
	let context;

	afterEach(() => {
		context?.db.close();
		if (context?.tempDir) {
			fs.rmSync(context.tempDir, { recursive: true, force: true });
		}
		delete process.env.UNICLOUD_DB_PATH;
		delete process.env.UNICLOUD_SECRET_HALF;
		delete process.env.OMNICLOUD_SECRET_HALF;
		delete process.env.UNICLOUD_DISABLE_TRANSFER_WORKER;
		delete process.env.CORS_ORIGIN;
		vi.resetModules();
	});

	it('allows alternate localhost vite ports in local mode', async () => {
		context = await loadAppWithEnv();

		const response = await request(context.app)
			.get('/api/auth/me')
			.set('Origin', 'http://localhost:5174')
			.expect(200);

		expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5174');
	});
});
