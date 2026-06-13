import Database from 'better-sqlite3';
import path from 'path';
import { env } from './env.js';

const dbPath = env.databasePath;

if (env.databasePathReason === 'legacy') {
	console.info(`Using SQLite database at ${path.basename(dbPath)} (legacy omnicloud.db fallback)`);
} else if (env.databasePathReason === 'env') {
	console.info(`Using SQLite database from UNICLOUD_DB_PATH`);
} else if (env.databasePathReason === 'new') {
	console.info(`Using SQLite database at ${path.basename(dbPath)} (new install)`);
}

export const LOCAL_USER_ID = 'local-default-user';
export const LOCAL_USER_EMAIL = 'local@unicloud.local';

export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL DEFAULT '',
    is_local INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS cloud_accounts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    email TEXT NOT NULL,
    provider TEXT NOT NULL,
    encrypted_credentials TEXT NOT NULL,
    total_space INTEGER NOT NULL,
    used_space INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'suspended', 'invalid_token')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS file_metadata (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    virtual_path TEXT NOT NULL,
    file_name TEXT NOT NULL,
    is_folder INTEGER NOT NULL DEFAULT 0,
	is_starred INTEGER NOT NULL DEFAULT 0,
    size INTEGER NOT NULL DEFAULT 0,
    mime_type TEXT,
    cloud_account_id TEXT NOT NULL,
    remote_file_id TEXT NOT NULL,
    remote_parent_id TEXT,
    remote_created_time TEXT,
    remote_modified_time TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(cloud_account_id) REFERENCES cloud_accounts(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS user_settings (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS cloud_transfer_jobs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('copy', 'move', 'backup')),
    status TEXT NOT NULL CHECK (status IN ('pending', 'queued', 'transferring', 'completed', 'failed', 'cancelled', 'partially_completed', 'skipped')),
    conflict_strategy TEXT NOT NULL CHECK (conflict_strategy IN ('keep_both', 'skip', 'replace', 'rename')),
    source_account_id TEXT NOT NULL,
    source_provider TEXT NOT NULL,
    source_file_id TEXT NOT NULL,
    source_remote_file_id TEXT NOT NULL,
    source_virtual_path TEXT NOT NULL,
    source_file_name TEXT NOT NULL,
    source_is_folder INTEGER NOT NULL DEFAULT 0,
    source_size INTEGER NOT NULL DEFAULT 0,
    source_mime_type TEXT,
    destination_account_id TEXT NOT NULL,
    destination_provider TEXT NOT NULL,
    destination_folder_id TEXT,
    destination_remote_parent_id TEXT,
    destination_virtual_path TEXT NOT NULL,
    destination_name TEXT,
    total_items INTEGER NOT NULL DEFAULT 0,
    completed_items INTEGER NOT NULL DEFAULT 0,
    failed_items INTEGER NOT NULL DEFAULT 0,
    skipped_items INTEGER NOT NULL DEFAULT 0,
    total_bytes INTEGER NOT NULL DEFAULT 0,
    transferred_bytes INTEGER NOT NULL DEFAULT 0,
    progress_percentage INTEGER NOT NULL DEFAULT 0,
    retry_count INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 3,
    cancellation_requested INTEGER NOT NULL DEFAULT 0,
    error_code TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    queued_at TEXT,
    started_at TEXT,
    completed_at TEXT,
    cancelled_at TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY(source_account_id) REFERENCES cloud_accounts(id) ON DELETE CASCADE,
    FOREIGN KEY(destination_account_id) REFERENCES cloud_accounts(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS cloud_transfer_items (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'queued', 'transferring', 'completed', 'failed', 'cancelled', 'partially_completed', 'skipped')),
    item_type TEXT NOT NULL CHECK (item_type IN ('file', 'folder')),
    source_file_id TEXT NOT NULL,
    source_remote_file_id TEXT NOT NULL,
    source_virtual_path TEXT NOT NULL,
    source_file_name TEXT NOT NULL,
    source_mime_type TEXT,
    source_size INTEGER NOT NULL DEFAULT 0,
    destination_virtual_path TEXT NOT NULL,
    destination_name TEXT NOT NULL,
    destination_remote_file_id TEXT,
    destination_remote_parent_id TEXT,
    total_bytes INTEGER NOT NULL DEFAULT 0,
    transferred_bytes INTEGER NOT NULL DEFAULT 0,
    retry_count INTEGER NOT NULL DEFAULT 0,
    error_code TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at TEXT,
    completed_at TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(job_id) REFERENCES cloud_transfer_jobs(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS cloud_transfer_logs (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    item_id TEXT,
    level TEXT NOT NULL CHECK (level IN ('debug', 'info', 'warn', 'error')),
    event TEXT NOT NULL,
    message TEXT NOT NULL,
    context_json TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(job_id) REFERENCES cloud_transfer_jobs(id) ON DELETE CASCADE,
    FOREIGN KEY(item_id) REFERENCES cloud_transfer_items(id) ON DELETE SET NULL
  );
`);

db.prepare(`
  INSERT OR IGNORE INTO users (id, email, password_hash, is_local)
  VALUES (?, ?, '', 1)
`).run(LOCAL_USER_ID, LOCAL_USER_EMAIL);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_id ON auth_sessions(user_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_accounts_user_provider_email
    ON cloud_accounts(user_id, provider, email);
  CREATE INDEX IF NOT EXISTS idx_cloud_accounts_user_id
    ON cloud_accounts(user_id);
  CREATE INDEX IF NOT EXISTS idx_file_virtual_path ON file_metadata(user_id, virtual_path);
  CREATE INDEX IF NOT EXISTS idx_file_remote_id ON file_metadata(user_id, remote_file_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_file_account_remote_id
    ON file_metadata(cloud_account_id, remote_file_id);
  CREATE INDEX IF NOT EXISTS idx_file_user_account_id
    ON file_metadata(user_id, cloud_account_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_user_settings_user_key
    ON user_settings(user_id, key);
  CREATE INDEX IF NOT EXISTS idx_cloud_transfer_jobs_user_status
    ON cloud_transfer_jobs(user_id, status, created_at);
  CREATE INDEX IF NOT EXISTS idx_cloud_transfer_jobs_queue
    ON cloud_transfer_jobs(status, queued_at, created_at);
  CREATE INDEX IF NOT EXISTS idx_cloud_transfer_items_job
    ON cloud_transfer_items(job_id, status, created_at);
  CREATE INDEX IF NOT EXISTS idx_cloud_transfer_logs_job
    ON cloud_transfer_logs(job_id, created_at);
`);
