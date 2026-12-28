import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getSetting, openDatabase, setSetting } from '../../server/src/core/db.js';
import {
  DEFAULT_GRACE_MINUTES,
  DEFAULT_OVERDUE_THRESHOLD_MINUTES,
  LESSON_STATUSES,
  TIMEZONE,
  ZALO_CONNECTION_STATES,
  ZALO_ERROR_CODES,
  ZALO_MODES,
} from '../../shared/src/contracts.js';

test('SQLite schema creates all 6 required tables, enables WAL/FK, and enforces UNIQUE(class_id, lesson_date, slot_index)', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nac-schema-'));
  const db = openDatabase(dataDir);

  try {
    const tables = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);

    assert.deepEqual(tables, [
      'app_settings',
      'classes',
      'excel_presets',
      'lessons',
      'send_logs',
      'templates',
    ]);

    const fk = db.prepare('PRAGMA foreign_keys;').get() as { foreign_keys: number };
    assert.equal(fk.foreign_keys, 1);

    const jm = db.prepare('PRAGMA journal_mode;').get() as { journal_mode: string };
    assert.equal(jm.journal_mode.toLowerCase(), 'wal');

    const ts = new Date().toISOString();
    const classRes = db
      .prepare(
        `INSERT INTO classes (name, zalo_group_name, default_end_time, grace_minutes, require_approval, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('9A', 'Lớp 9A', '19:30', 15, 0, 1, ts, ts);
    const classId = Number(classRes.lastInsertRowid);

    // Insert slot 1
    db.prepare(
      `INSERT INTO lessons (class_id, lesson_date, slot_index, topic, end_time, scheduled_send_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(classId, '2026-12-28', 1, 'Bài 1', '19:30', ts, 'scheduled', ts, ts);

    // Same (class_id, lesson_date, slot_index=1) must fail UNIQUE
    assert.throws(() => {
      db.prepare(
        `INSERT INTO lessons (class_id, lesson_date, slot_index, topic, end_time, scheduled_send_at, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(classId, '2026-12-28', 1, 'Trùng buổi', '19:30', ts, 'scheduled', ts, ts);
    }, /UNIQUE constraint failed/);

    // Different slot_index on same date is allowed
    db.prepare(
      `INSERT INTO lessons (class_id, lesson_date, slot_index, topic, end_time, scheduled_send_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(classId, '2026-12-28', 2, 'Bài tăng cường', '21:00', ts, 'scheduled', ts, ts);

    // Foreign key enforced for templates
    assert.throws(() => {
      db.prepare(
        `INSERT INTO templates (class_id, name, body, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(99999, 'Invalid', 'Body', 1, ts, ts);
    }, /FOREIGN KEY constraint failed/);

    // app_settings upsert helper
    setSetting(db, 'test_key', 'v1', ts);
    assert.equal(getSetting(db, 'test_key'), 'v1');
    setSetting(db, 'test_key', 'v2', ts);
    assert.equal(getSetting(db, 'test_key'), 'v2');
  } finally {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('shared contracts expose required constants and enums', () => {
  assert.equal(TIMEZONE, 'Asia/Ho_Chi_Minh');
  assert.equal(DEFAULT_GRACE_MINUTES, 15);
  assert.equal(DEFAULT_OVERDUE_THRESHOLD_MINUTES, 120);
  assert.deepEqual(LESSON_STATUSES, [
    'scheduled',
    'pending_approval',
    'postponed',
    'cancelled',
    'sending',
    'sent',
    'failed',
    'overdue',
  ]);
  assert.deepEqual(ZALO_MODES, ['fake', 'dry-run', 'real']);
  assert.deepEqual(ZALO_CONNECTION_STATES, ['connected', 'qr_required', 'disconnected', 'error']);
  assert.deepEqual(ZALO_ERROR_CODES, [
    'GROUP_NOT_FOUND',
    'AMBIGUOUS_GROUP',
    'NOT_LOGGED_IN',
    'SEND_FAILED',
    'BROWSER_ERROR',
  ]);
});
