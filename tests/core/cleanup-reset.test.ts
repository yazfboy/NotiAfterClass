import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium, type Page } from 'playwright';
import { createApp } from '../../server/src/app.js';
import type { ClassConfig, Lesson, SystemDataSummary, SystemResetResult } from '../../shared/src/contracts.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function extractCookiePair(setCookieHeader: string | null): string {
  assert.ok(setCookieHeader, 'Expected Set-Cookie header');
  const firstPart = setCookieHeader.split(';')[0]?.trim();
  assert.ok(firstPart && firstPart.includes('='), 'Expected valid cookie key=value');
  return firstPart;
}

async function apiLogin(baseUrl: string, username: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200);
  return extractCookiePair(res.headers.get('set-cookie'));
}

async function checkNoHorizontalOverflow(
  page: Page,
  viewport: { width: number; height: number },
  label: string,
): Promise<void> {
  await page.setViewportSize(viewport);
  await page.waitForTimeout(120);
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 2,
    `Horizontal overflow at ${label} (${viewport.width}x${viewport.height}): scrollWidth=${metrics.scrollWidth}, clientWidth=${metrics.clientWidth}`,
  );
}

test('Cleanup & Reset APIs enforce auth, guard sending lessons, clear selectively, and reset cleanly across restart', async (t) => {
  const dataDir = makeTempDir('nac-cleanup-api-');
  const zaloProfileDir = makeTempDir('nac-cleanup-profile-');
  const creds = { adminUsername: 'admin', adminPassword: 'CleanupPassword!2026' };

  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(zaloProfileDir, { recursive: true, force: true });
  });

  const app1 = createApp({
    port: 0,
    dataDir,
    zaloProfileDir,
    zaloMode: 'dry-run',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });

  try {
    const { port } = await app1.start();
    const base = `http://127.0.0.1:${port}`;

    // 1) Auth 401 checks for all new endpoints
    const protectedEndpoints = [
      { method: 'GET', path: '/api/system/summary' },
      { method: 'POST', path: '/api/system/reset' },
      { method: 'DELETE', path: '/api/classes' },
      { method: 'DELETE', path: '/api/lessons' },
      { method: 'DELETE', path: '/api/lessons/1' },
      { method: 'DELETE', path: '/api/zalo/logs' },
    ];
    for (const ep of protectedEndpoints) {
      const res = await fetch(`${base}${ep.path}`, { method: ep.method });
      assert.equal(res.status, 401, `${ep.method} ${ep.path} must return 401`);
    }

    const cookie = await apiLogin(base, creds.adminUsername, creds.adminPassword);
    const headers = { 'Content-Type': 'application/json', Cookie: cookie };

    // Seed 2 classes
    const cls9A = ((await (
      await fetch(`${base}/api/classes`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: '9A', zalo_group_name: 'Lớp 9A', default_end_time: '19:30' }),
      })
    ).json()) as { class: ClassConfig }).class;
    const cls9B = ((await (
      await fetch(`${base}/api/classes`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: '9B', zalo_group_name: 'Lớp 9B', default_end_time: '20:00' }),
      })
    ).json()) as { class: ClassConfig }).class;

    // Seed lessons in multiple statuses directly in SQLite
    const ts = new Date().toISOString();
    const insertLesson = app1.db.prepare(
      `INSERT INTO lessons (class_id, lesson_date, slot_index, topic, end_time, scheduled_send_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const idSent = Number(insertLesson.run(cls9A.id, '2026-12-20', 1, 'Sent topic', '19:30', ts, 'sent', ts, ts).lastInsertRowid);
    const idCancelled = Number(insertLesson.run(cls9A.id, '2026-12-21', 1, 'Cancelled topic', '19:30', ts, 'cancelled', ts, ts).lastInsertRowid);
    const idScheduled = Number(insertLesson.run(cls9A.id, '2026-12-22', 1, 'Scheduled topic', '19:30', ts, 'scheduled', ts, ts).lastInsertRowid);
    const idPostponed = Number(insertLesson.run(cls9B.id, '2026-12-23', 1, 'Postponed topic', '20:00', ts, 'postponed', ts, ts).lastInsertRowid);
    const idSending = Number(insertLesson.run(cls9B.id, '2026-12-24', 1, 'Sending topic', '20:00', ts, 'sending', ts, ts).lastInsertRowid);

    // Seed send_log + screenshot file + custom template + excel preset
    const shotPath = path.join(app1.config.screenshotsDir, 'err-test.png');
    fs.writeFileSync(shotPath, 'fake-png-content');
    app1.db
      .prepare(
        `INSERT INTO send_logs (lesson_id, class_id, zalo_group_name, message, mode, dry_run, is_test, status, screenshot_path, created_at)
         VALUES (?, ?, ?, ?, 'dry-run', 1, 0, 'failed', 'err-test.png', ?)`,
      )
      .run(idSent, cls9A.id, 'Lớp 9A', 'Test log message', ts);
    app1.db
      .prepare(
        `INSERT INTO templates (class_id, name, body, is_active, created_at, updated_at)
         VALUES (?, 'Custom 9A', 'Hello {{topic}}', 1, ?, ?)`,
      )
      .run(cls9A.id, ts, ts);
    app1.db
      .prepare(
        `INSERT INTO excel_presets (name, mode, sheet_name, header_row, column_mapping_json, is_default, created_at, updated_at)
         VALUES ('Preset 1', 'single_sheet', NULL, 1, '{"lesson_date":"Ngày","topic":"Bài"}', 0, ?, ?)`,
      )
      .run(ts, ts);

    // Summary check
    const sumRes = await fetch(`${base}/api/system/summary`, { headers: { Cookie: cookie } });
    assert.equal(sumRes.status, 200);
    const { summary } = (await sumRes.json()) as { summary: SystemDataSummary };
    assert.deepEqual(summary, {
      classes: 2,
      lessons: 5,
      completedLessons: 2,
      pendingLessons: 3,
      templates: 1,
      presets: 1,
      logs: 1,
    });

    // Invalid scope rejected
    const badScope = await fetch(`${base}/api/lessons?scope=invalid`, { method: 'DELETE', headers: { Cookie: cookie } });
    assert.equal(badScope.status, 400);

    // Deleting sending lesson or all lessons while sending is blocked with 409
    const delSending = await fetch(`${base}/api/lessons/${idSending}`, { method: 'DELETE', headers: { Cookie: cookie } });
    assert.equal(delSending.status, 409);
    const delAllBlocked = await fetch(`${base}/api/lessons?scope=all`, { method: 'DELETE', headers: { Cookie: cookie } });
    assert.equal(delAllBlocked.status, 409);
    const resetBlocked = await fetch(`${base}/api/system/reset`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ confirm: true }),
    });
    assert.equal(resetBlocked.status, 409);

    // scope=completed deletes only sent & cancelled
    const delDone = await fetch(`${base}/api/lessons?scope=completed`, { method: 'DELETE', headers: { Cookie: cookie } });
    assert.equal(delDone.status, 200);
    const delDoneJson = (await delDone.json()) as { deletedLessons: number };
    assert.equal(delDoneJson.deletedLessons, 2);

    const remaining1 = ((await (await fetch(`${base}/api/lessons`, { headers: { Cookie: cookie } })).json()) as { lessons: Lesson[] }).lessons;
    assert.deepEqual(
      remaining1.map((l) => l.id).sort((a, b) => a - b),
      [idScheduled, idPostponed, idSending].sort((a, b) => a - b),
    );
    assert.equal(remaining1.some((l) => l.id === idCancelled), false);

    // Clear single lesson
    const delOne = await fetch(`${base}/api/lessons/${idScheduled}`, { method: 'DELETE', headers: { Cookie: cookie } });
    assert.equal(delOne.status, 200);

    // Switch sending -> scheduled so remaining bulk operations can proceed
    app1.db.prepare("UPDATE lessons SET status = 'scheduled' WHERE id = ?").run(idSending);

    // Force-delete class 9B (has lessons): default DELETE returns 409, ?force=true deletes class + lessons
    const del9BDefault = await fetch(`${base}/api/classes/${cls9B.id}`, { method: 'DELETE', headers: { Cookie: cookie } });
    assert.equal(del9BDefault.status, 409);
    const del9BDefaultBody = (await del9BDefault.json()) as { code: string };
    assert.equal(del9BDefaultBody.code, 'CLASS_HAS_LESSONS');
    const del9BForce = await fetch(`${base}/api/classes/${cls9B.id}?force=true`, { method: 'DELETE', headers: { Cookie: cookie } });
    assert.equal(del9BForce.status, 200);
    const del9BJson = (await del9BForce.json()) as { deletedLessons: number };
    assert.equal(del9BJson.deletedLessons, 2);

    // DELETE /api/classes without ?confirm=true must return 400 CONFIRMATION_REQUIRED (FIX-16)
    const delAllNoConfirm = await fetch(`${base}/api/classes`, { method: 'DELETE', headers: { Cookie: cookie } });
    assert.equal(delAllNoConfirm.status, 400);
    const delAllNoConfirmBody = (await delAllNoConfirm.json()) as { code: string };
    assert.equal(delAllNoConfirmBody.code, 'CONFIRMATION_REQUIRED');

    // Clear logs removes log row and screenshot file
    assert.equal(fs.existsSync(shotPath), true);
    const delLogs = await fetch(`${base}/api/zalo/logs`, { method: 'DELETE', headers: { Cookie: cookie } });
    assert.equal(delLogs.status, 200);
    const delLogsJson = (await delLogs.json()) as { deletedLogs: number; deletedScreenshots: number };
    assert.equal(delLogsJson.deletedLogs, 1);
    assert.equal(delLogsJson.deletedScreenshots, 1);
    assert.equal(fs.existsSync(shotPath), false);

    // Re-add lesson & log, verify reset requires confirm: true
    insertLesson.run(cls9A.id, '2026-12-29', 1, 'Extra topic', '19:30', ts, 'scheduled', ts, ts);
    const resetNoConfirm = await fetch(`${base}/api/system/reset`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(resetNoConfirm.status, 400);

    // Full reset with confirm: true
    const resetRes = await fetch(`${base}/api/system/reset`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ confirm: true, resetZaloProfile: false }),
    });
    assert.equal(resetRes.status, 200);
    const resetJson = (await resetRes.json()) as SystemResetResult;
    assert.equal(resetJson.ok, true);
    assert.equal(resetJson.cleared.classes, 1);
    assert.equal(resetJson.cleared.lessons, 1);
    assert.equal(resetJson.cleared.templates, 1);
    assert.equal(resetJson.cleared.presets, 1);
    assert.equal(resetJson.cleared.zaloProfileCleared, false);
  } finally {
    await app1.close();
  }

  // Restart and verify clean persisted state + default template exists
  const app2 = createApp({
    port: 0,
    dataDir,
    zaloProfileDir,
    zaloMode: 'dry-run',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });
  try {
    const { port } = await app2.start();
    const base = `http://127.0.0.1:${port}`;
    const cookie = await apiLogin(base, creds.adminUsername, creds.adminPassword);

    const { summary } = (await (await fetch(`${base}/api/system/summary`, { headers: { Cookie: cookie } })).json()) as {
      summary: SystemDataSummary;
    };
    assert.deepEqual(summary, {
      classes: 0,
      lessons: 0,
      completedLessons: 0,
      pendingLessons: 0,
      templates: 0,
      presets: 0,
      logs: 0,
    });
    const defaultTpl = app2.db.prepare('SELECT COUNT(*) AS cnt FROM templates WHERE class_id IS NULL').get() as { cnt: number };
    assert.equal(defaultTpl.cnt, 1, 'Default template must be re-seeded after reset');
  } finally {
    await app2.close();
  }
});

test('Playwright UI: confirmation modals guard bulk delete, clear all classes, and full app reset with zero overflow', { timeout: 120_000 }, async (t) => {
  const dataDir = makeTempDir('nac-cleanup-ui-');
  const zaloProfileDir = makeTempDir('nac-cleanup-ui-profile-');
  const app = createApp({
    port: 0,
    dataDir,
    zaloProfileDir,
    desktopMode: true,
    zaloMode: 'dry-run',
    disableScheduler: true,
    silentLogs: true,
  });

  const browser = await chromium.launch({ headless: true });

  t.after(async () => {
    await browser.close().catch(() => {});
    await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(zaloProfileDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  // Seed 2 classes & 3 lessons (1 sent, 1 cancelled, 1 scheduled)
  const ts = new Date().toISOString();
  const c1 = Number(
    app.db
      .prepare("INSERT INTO classes (name, zalo_group_name, default_end_time, grace_minutes, require_approval, active, created_at, updated_at) VALUES ('9A', 'Lớp 9A', '19:30', 15, 0, 1, ?, ?)")
      .run(ts, ts).lastInsertRowid,
  );
  const c2 = Number(
    app.db
      .prepare("INSERT INTO classes (name, zalo_group_name, default_end_time, grace_minutes, require_approval, active, created_at, updated_at) VALUES ('9B', 'Lớp 9B', '20:00', 15, 0, 1, ?, ?)")
      .run(ts, ts).lastInsertRowid,
  );
  app.db
    .prepare("INSERT INTO lessons (class_id, lesson_date, slot_index, topic, rendered_message, end_time, scheduled_send_at, status, created_at, updated_at) VALUES (?, '2026-12-20', 1, 'T1', 'Msg 1', '19:30', ?, 'sent', ?, ?)")
    .run(c1, ts, ts, ts);
  app.db
    .prepare("INSERT INTO lessons (class_id, lesson_date, slot_index, topic, rendered_message, end_time, scheduled_send_at, status, created_at, updated_at) VALUES (?, '2026-12-21', 1, 'T2', 'Msg 2', '19:30', ?, 'cancelled', ?, ?)")
    .run(c1, ts, ts, ts);
  app.db
    .prepare("INSERT INTO lessons (class_id, lesson_date, slot_index, topic, rendered_message, end_time, scheduled_send_at, status, created_at, updated_at) VALUES (?, '2026-12-22', 1, 'T3', 'Msg 3', '20:00', ?, 'scheduled', ?, ?)")
    .run(c2, ts, ts, ts);

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];

  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
  });

  await page.goto(baseUrl, { waitUntil: 'networkidle' });

  // Verify Hôm nay responsive overflow before actions
  await checkNoHorizontalOverflow(page, { width: 1280, height: 800 }, 'desktop/Hôm nay');
  await checkNoHorizontalOverflow(page, { width: 390, height: 844 }, 'mobile/Hôm nay');
  await page.setViewportSize({ width: 1280, height: 800 });

  // 1) Queue: click "Xóa buổi đã xong" -> Cancel keeps data -> Confirm deletes sent+cancelled
  await page.getByRole('button', { name: 'Hàng đợi', exact: true }).click();
  await page.locator('[data-testid="clear-done-lessons-btn"]').waitFor({ timeout: 10_000 });
  await page.locator('[data-testid="clear-done-lessons-btn"]').click();
  await page.locator('[data-testid="confirm-modal"]').waitFor({ timeout: 5_000 });
  await page.locator('[data-testid="confirm-modal-cancel"]').click();
  assert.equal(await page.locator('[data-testid^="lesson-card-"]').count(), 3, 'Cancel must not delete');

  await page.locator('[data-testid="clear-done-lessons-btn"]').click();
  await page.locator('[data-testid="confirm-modal-submit"]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid^="lesson-card-"]').length === 1, undefined, { timeout: 10_000 });

  // 2) Queue: click "Xóa toàn bộ lịch" -> Confirm empties queue
  await page.locator('[data-testid="clear-all-lessons-btn"]').click();
  await page.locator('[data-testid="confirm-modal-submit"]').click();
  await page.getByText(/Chưa có buổi học nào trong hàng đợi/i).waitFor({ timeout: 10_000 });

  // 3) Classes: click "Xóa toàn bộ lớp" -> Confirm empties classes
  await page.getByRole('button', { name: 'Lớp học', exact: true }).click();
  await page.locator('[data-testid="clear-all-classes-btn"]').waitFor({ timeout: 10_000 });
  await page.locator('[data-testid="clear-all-classes-btn"]').click();
  await page.locator('[data-testid="confirm-modal-submit"]').click();
  await page.getByText(/Chưa có lớp học nào/i).waitFor({ timeout: 10_000 });

  // 4) Re-seed 1 class + 1 log, then test DataManagerModal full reset
  app.db
    .prepare("INSERT INTO classes (name, zalo_group_name, default_end_time, grace_minutes, require_approval, active, created_at, updated_at) VALUES ('10A', 'Lớp 10A', '18:00', 15, 0, 1, ?, ?)")
    .run(ts, ts);
  await page.locator('[data-testid="open-data-manager-btn"]').click();
  await page.locator('[data-testid="data-manager-modal"]').waitFor({ timeout: 5_000 });
  await page.locator('[data-testid="dm-reset-app"]').click();
  await page.locator('[data-testid="confirm-modal"]').waitFor({ timeout: 5_000 });
  await page.locator('[data-testid="confirm-modal-submit"]').click();
  await page.locator('[data-testid="data-manager-modal"]').getByText(/Đã đặt lại ứng dụng về như mới/i).waitFor({ timeout: 10_000 });

  const finalClasses = app.db.prepare('SELECT COUNT(*) AS cnt FROM classes').get() as { cnt: number };
  assert.equal(finalClasses.cnt, 0);

  // Close modal and check responsive across all tabs
  await page.locator('[data-testid="data-manager-modal"]').getByRole('button', { name: 'Đóng' }).click();
  for (const label of ['Hôm nay', 'Hàng đợi', 'Nhập Excel', 'Lớp học', 'Template', 'Kết nối Zalo & Nhật ký']) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await checkNoHorizontalOverflow(page, { width: 1280, height: 800 }, `desktop/${label}`);
    await checkNoHorizontalOverflow(page, { width: 390, height: 844 }, `mobile/${label}`);
  }

  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${JSON.stringify(consoleErrors)}`);
  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${JSON.stringify(pageErrors)}`);
  assert.deepEqual(serverErrors, [], `Unexpected HTTP 5xx errors: ${JSON.stringify(serverErrors)}`);
});

test('Reset preserves zalo_mode unless resetZaloProfile=true, and dry-run sent lessons can be reopened safely', async (t) => {
  const dataDir = makeTempDir('nac-reset-mode-');
  const zaloProfileDir = makeTempDir('nac-reset-mode-prof-');
  const prevEnvMode = process.env.ZALO_MODE;
  delete process.env.ZALO_MODE;

  t.after(() => {
    if (prevEnvMode !== undefined) {
      process.env.ZALO_MODE = prevEnvMode;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(zaloProfileDir, { recursive: true, force: true });
  });

  // 1) Switch to 'fake' (persisted), reset with resetZaloProfile=false -> restart MUST keep 'fake'
  const app1 = createApp({
    port: 0,
    dataDir,
    zaloProfileDir,
    desktopMode: true,
    disableScheduler: true,
    silentLogs: true,
  });
  try {
    const { port } = await app1.start();
    const base = `http://127.0.0.1:${port}`;
    const sw = await fetch(`${base}/api/zalo/mode`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'fake' }),
    });
    assert.equal(sw.status, 200);

    const resetKeep = await fetch(`${base}/api/system/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true, resetZaloProfile: false }),
    });
    assert.equal(resetKeep.status, 200);
  } finally {
    await app1.close();
  }

  const app2 = createApp({
    port: 0,
    dataDir,
    zaloProfileDir,
    desktopMode: true,
    disableScheduler: true,
    silentLogs: true,
  });
  try {
    const { port } = await app2.start();
    const base = `http://127.0.0.1:${port}`;
    const health = (await (await fetch(`${base}/api/health`)).json()) as { zalo_mode: string };
    assert.equal(health.zalo_mode, 'fake', 'Reset with resetZaloProfile=false must preserve zalo_mode across restart');

    // Reset with resetZaloProfile=true -> resets zalo_mode back to dry-run
    const resetWipe = await fetch(`${base}/api/system/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true, resetZaloProfile: true }),
    });
    assert.equal(resetWipe.status, 200);
  } finally {
    await app2.close();
  }

  // 2) After resetZaloProfile=true, desktopMode restarts in dry-run; test dry-run badge & reopen-dry-run
  const app3 = createApp({
    port: 0,
    dataDir,
    zaloProfileDir,
    desktopMode: true,
    disableScheduler: true,
    silentLogs: true,
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const { port } = await app3.start();
    const base = `http://127.0.0.1:${port}`;
    const health = (await (await fetch(`${base}/api/health`)).json()) as { zalo_mode: string };
    assert.equal(health.zalo_mode, 'dry-run');

    const nowIso = new Date().toISOString();
    const pastIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const clsId = Number(
      app3.db
        .prepare("INSERT INTO classes (name, zalo_group_name, default_end_time, grace_minutes, require_approval, active, created_at, updated_at) VALUES ('9A', 'Lớp 9A', '19:30', 15, 0, 1, ?, ?)")
        .run(nowIso, nowIso).lastInsertRowid,
    );
    const clsApprovalId = Number(
      app3.db
        .prepare("INSERT INTO classes (name, zalo_group_name, default_end_time, grace_minutes, require_approval, active, created_at, updated_at) VALUES ('9B', 'Lớp 9B', '19:30', 15, 1, 1, ?, ?)")
        .run(nowIso, nowIso).lastInsertRowid,
    );
    const dryLessonId = Number(
      app3.db
        .prepare("INSERT INTO lessons (class_id, lesson_date, slot_index, topic, rendered_message, end_time, scheduled_send_at, status, created_at, updated_at) VALUES (?, '2026-12-30', 1, 'Dry', 'Dry msg', '19:30', ?, 'scheduled', ?, ?)")
        .run(clsId, pastIso, nowIso, nowIso).lastInsertRowid,
    );
    const dryFutureLessonId = Number(
      app3.db
        .prepare("INSERT INTO lessons (class_id, lesson_date, slot_index, topic, rendered_message, end_time, scheduled_send_at, status, created_at, updated_at) VALUES (?, '2026-12-31', 1, 'Dry Future', 'Dry future msg', '19:30', ?, 'scheduled', ?, ?)")
        .run(clsId, futureIso, nowIso, nowIso).lastInsertRowid,
    );
    const dryApprovalLessonId = Number(
      app3.db
        .prepare("INSERT INTO lessons (class_id, lesson_date, slot_index, topic, rendered_message, end_time, scheduled_send_at, status, created_at, updated_at) VALUES (?, '2026-12-31', 1, 'Dry Approval', 'Dry approval msg', '19:30', ?, 'scheduled', ?, ?)")
        .run(clsApprovalId, futureIso, nowIso, nowIso).lastInsertRowid,
    );
    const realLessonId = Number(
      app3.db
        .prepare("INSERT INTO lessons (class_id, lesson_date, slot_index, topic, rendered_message, end_time, scheduled_send_at, status, sent_at, created_at, updated_at) VALUES (?, '2026-12-31', 2, 'Real', 'Real msg', '19:30', ?, 'sent', ?, ?, ?)")
        .run(clsId, nowIso, nowIso, nowIso, nowIso).lastInsertRowid,
    );
    app3.db
      .prepare("INSERT INTO send_logs (lesson_id, class_id, zalo_group_name, message, mode, dry_run, is_test, status, created_at) VALUES (?, ?, 'Lớp 9A', 'Real msg', 'real', 0, 0, 'sent', ?)")
      .run(realLessonId, clsId, nowIso);

    // Send dry-run lessons in dry-run mode
    const sendRes = await fetch(`${base}/api/lessons/${dryLessonId}/send`, { method: 'POST' });
    assert.equal(sendRes.status, 200);
    const sendJson = (await sendRes.json()) as { lesson: Lesson };
    assert.equal(sendJson.lesson.status, 'sent');
    assert.equal(sendJson.lesson.last_send_mode, 'dry-run');
    assert.equal(sendJson.lesson.last_send_dry_run, true);

    const sendFutureRes = await fetch(`${base}/api/lessons/${dryFutureLessonId}/send`, { method: 'POST' });
    assert.equal(sendFutureRes.status, 200);
    const sendApprovalRes = await fetch(`${base}/api/lessons/${dryApprovalLessonId}/send`, { method: 'POST' });
    assert.equal(sendApprovalRes.status, 200);

    // FIX-20: Future dry-run lesson (require_approval=false) reopens to 'scheduled'
    const reopenFuture = await fetch(`${base}/api/lessons/${dryFutureLessonId}/reopen-dry-run`, { method: 'POST' });
    assert.equal(reopenFuture.status, 200);
    const reopenFutureJson = (await reopenFuture.json()) as { lesson: Lesson };
    assert.equal(reopenFutureJson.lesson.status, 'scheduled');
    assert.equal(reopenFutureJson.lesson.sent_at, null);

    // FIX-20: Future dry-run lesson (require_approval=true) reopens to 'pending_approval'
    const reopenApproval = await fetch(`${base}/api/lessons/${dryApprovalLessonId}/reopen-dry-run`, { method: 'POST' });
    assert.equal(reopenApproval.status, 200);
    const reopenApprovalJson = (await reopenApproval.json()) as { lesson: Lesson };
    assert.equal(reopenApprovalJson.lesson.status, 'pending_approval');
    assert.equal(reopenApprovalJson.lesson.sent_at, null);

    // Cannot reopen a lesson sent in real mode
    const reopenReal = await fetch(`${base}/api/lessons/${realLessonId}/reopen-dry-run`, { method: 'POST' });
    assert.equal(reopenReal.status, 409);
    const reopenRealJson = (await reopenReal.json()) as { code: string };
    assert.equal(reopenRealJson.code, 'NOT_DRY_RUN_SENT');

    // UI check: warning banner visible at desktop & mobile without overflow, and past-due reopen -> pending_approval (FIX-20)
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(base, { waitUntil: 'networkidle' });
    await page.locator('[data-testid="dry-run-warning-banner"]').waitFor({ timeout: 10_000 });
    await checkNoHorizontalOverflow(page, { width: 1280, height: 800 }, 'desktop/dry-run-banner');
    await checkNoHorizontalOverflow(page, { width: 390, height: 844 }, 'mobile/dry-run-banner');
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.getByRole('button', { name: 'Hàng đợi', exact: true }).click();
    await page.locator(`[data-testid="lesson-dryrun-badge-${dryLessonId}"]`).waitFor({ timeout: 10_000 });
    await page.locator(`[data-testid="reopen-dryrun-${dryLessonId}"]`).click();
    await page.waitForFunction(
      (id: number) =>
        document.querySelector(`[data-testid="lesson-card-${id}"]`)?.getAttribute('data-lesson-status') === 'pending_approval',
      dryLessonId,
      { timeout: 10_000 },
    );

    const reopenedRes = (await (await fetch(`${base}/api/lessons/${dryLessonId}`)).json()) as { lesson: Lesson };
    assert.equal(reopenedRes.lesson.status, 'pending_approval');
    assert.equal(reopenedRes.lesson.sent_at, null);
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await app3.close();
  }
});
