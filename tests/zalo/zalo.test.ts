import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../../server/src/app.js';
import { createLogger } from '../../server/src/core/logger.js';
import {
  createDryRunZaloSender,
  createFakeZaloServer,
  createRealZaloSender,
} from '../../server/src/modules/zalo/index.js';
import { normalizeGroupName } from '../../server/src/modules/zalo/utils.js';
import type { Lesson, SendLog } from '../../shared/src/contracts.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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
  assert.equal(res.status, 200, 'API login should succeed');
  return extractCookiePair(res.headers.get('set-cookie'));
}

function insertSampleLesson(
  app: ReturnType<typeof createApp>,
  classId: number,
  lessonDate = '2026-12-30',
): Lesson {
  const nowIso = new Date().toISOString();
  const res = app.db
    .prepare(
      `INSERT INTO lessons (
         class_id, lesson_date, slot_index, topic, homework, notes,
         end_time, scheduled_send_at, custom_message, rendered_message,
         status, attempts, last_error, sent_at, source_sheet, source_row,
         created_at, updated_at
       ) VALUES (?, ?, 1, ?, ?, ?, '19:30', ?, NULL, ?, 'scheduled', 0, NULL, NULL, 'Sheet1', 2, ?, ?)`,
    )
    .run(
      classId,
      lessonDate,
      'Ôn tập học kỳ',
      'Bài 1-5 trang 50',
      'Nhớ mang vở ghi',
      '2026-12-30T12:45:00.000Z',
      'Thông báo lớp học: Ôn tập học kỳ',
      nowIso,
      nowIso,
    );

  return app.db
    .prepare('SELECT * FROM lessons WHERE id = ?')
    .get(Number(res.lastInsertRowid)) as unknown as Lesson;
}

test('AC1: dry-run mode never launches browser and logs dry_run=true for both lesson send and test-send', { timeout: 30_000 }, async (t) => {
  const dataDir = makeTempDir('nac-2c-dryrun-');
  const zaloProfileDir = makeTempDir('nac-2c-dryrun-prof-');
  const creds = { adminUsername: 'admin', adminPassword: 'DryRunPassword!2026' };

  const app = createApp({
    port: 0,
    dataDir,
    zaloProfileDir,
    zaloMode: 'dry-run',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });

  t.after(async () => {
    await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(zaloProfileDir, { recursive: true, force: true });
  });

  // Direct unit check on dryRunZaloSender
  const directDryRun = createDryRunZaloSender({ now: () => new Date(), logger: createLogger(true) });
  const directEmpty = await directDryRun.sendMessage({ groupName: '   ', message: 'Hi' });
  assert.equal(directEmpty.ok, false);
  assert.equal(directEmpty.dry_run, true);
  assert.equal(directEmpty.error_code, 'GROUP_NOT_FOUND');

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const cookie = await apiLogin(baseUrl, creds.adminUsername, creds.adminPassword);

  // Status reports dry-run connected
  const statusRes = await fetch(`${baseUrl}/api/zalo/status`, { headers: { Cookie: cookie } });
  assert.equal(statusRes.status, 200);
  const { status } = (await statusRes.json()) as {
    status: { mode: string; state: string; checkedAt: string; hasProfile: boolean };
  };
  assert.equal(status.mode, 'dry-run');
  assert.equal(status.state, 'connected');
  assert.ok(status.checkedAt);
  assert.equal(typeof status.hasProfile, 'boolean');

  // QR reports no QR needed in dry-run
  const qrRes = await fetch(`${baseUrl}/api/zalo/qr`, { headers: { Cookie: cookie } });
  assert.equal(qrRes.status, 200);
  const qrData = (await qrRes.json()) as { state: string; qr_data_url: string | null };
  assert.equal(qrData.state, 'connected');
  assert.equal(qrData.qr_data_url, null);

  // Create class & lesson
  const clsRes = await fetch(`${baseUrl}/api/classes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      name: '9A',
      zalo_group_name: 'Lớp 9A',
      default_end_time: '19:30',
    }),
  });
  assert.equal(clsRes.status, 201);
  const { class: cls } = (await clsRes.json()) as { class: { id: number } };
  const lesson = insertSampleLesson(app, cls.id);

  // Test send succeeds with dry_run = true and does NOT touch lessons
  const testSendRes = await fetch(`${baseUrl}/api/zalo/test-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      groupName: 'Nhóm Test GV',
      message: 'Kiểm tra chế độ dry-run',
      classId: cls.id,
    }),
  });
  assert.equal(testSendRes.status, 200);
  const testBody = (await testSendRes.json()) as { ok: boolean; log: SendLog };
  assert.equal(testBody.ok, true);
  assert.equal(testBody.log.mode, 'dry-run');
  assert.equal(testBody.log.dry_run, true);
  assert.equal(testBody.log.is_test, true);
  assert.equal(testBody.log.lesson_id, null);

  const lessonAfterTest = app.db
    .prepare('SELECT status, sent_at, attempts FROM lessons WHERE id = ?')
    .get(lesson.id) as { status: string; sent_at: string | null; attempts: number };
  assert.equal(lessonAfterTest.status, 'scheduled');
  assert.equal(lessonAfterTest.sent_at, null);
  assert.equal(lessonAfterTest.attempts, 0);

  // Real lesson send in dry-run mode also logs mode='dry-run', dry_run=true
  const sendLessonRes = await fetch(`${baseUrl}/api/lessons/${lesson.id}/send`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(sendLessonRes.status, 200);

  const logsRes = await fetch(`${baseUrl}/api/zalo/logs?mode=dry-run`, { headers: { Cookie: cookie } });
  assert.equal(logsRes.status, 200);
  const { logs } = (await logsRes.json()) as { logs: SendLog[] };
  assert.equal(logs.length, 2);
  assert.ok(logs.every((l) => l.mode === 'dry-run' && l.dry_run === true));
  assert.equal(logs.filter((l) => l.is_test).length, 1);
  assert.equal(logs.filter((l) => !l.is_test && l.lesson_id === lesson.id).length, 1);

  // Profile directory was never populated with Chromium files in dry-run mode
  assert.deepEqual(fs.readdirSync(zaloProfileDir), []);
});

test('AC2: remote QR flow via Fake Zalo Web with Playwright persistent profile persists across restart and supports logout', { timeout: 120_000 }, async (t) => {
  const dataDir = makeTempDir('nac-2c-qr-data-');
  const zaloProfileDir = makeTempDir('nac-2c-qr-prof-');
  const prevFakeZaloUrl = process.env.FAKE_ZALO_URL;
  const creds = { adminUsername: 'admin', adminPassword: 'QrPassword!2026' };

  let activeFakeZalo = await createFakeZaloServer({ port: 0, host: '127.0.0.1', requireQrAuth: true });
  activeFakeZalo.addGroup('Lớp 9A');
  const fakePort = activeFakeZalo.port;
  process.env.FAKE_ZALO_URL = activeFakeZalo.url;

  t.after(async () => {
    await activeFakeZalo.close().catch(() => {});
    if (prevFakeZaloUrl === undefined) {
      delete process.env.FAKE_ZALO_URL;
    } else {
      process.env.FAKE_ZALO_URL = prevFakeZaloUrl;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(zaloProfileDir, { recursive: true, force: true });
  });

  // Instance 1: Fresh profile must require QR
  const app1 = createApp({
    port: 0,
    dataDir,
    zaloProfileDir,
    zaloMode: 'fake',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });

  try {
    const { port } = await app1.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const cookie = await apiLogin(baseUrl, creds.adminUsername, creds.adminPassword);

    // 1) Status is qr_required
    const st1Res = await fetch(`${baseUrl}/api/zalo/status`, { headers: { Cookie: cookie } });
    assert.equal(st1Res.status, 200);
    const st1 = ((await st1Res.json()) as { status: { state: string; mode: string } }).status;
    assert.equal(st1.mode, 'fake');
    assert.equal(st1.state, 'qr_required');

    // 2) GET /api/zalo/qr captures a genuine PNG QR image from Playwright
    const qrRes = await fetch(`${baseUrl}/api/zalo/qr`, { headers: { Cookie: cookie } });
    assert.equal(qrRes.status, 200);
    const qrBody = (await qrRes.json()) as { state: string; qr_data_url: string; qrImageDataUrl: string };
    assert.equal(qrBody.state, 'qr_required');
    assert.ok(qrBody.qr_data_url.startsWith('data:image/png;base64,'), 'QR must be PNG base64 data URL');
    assert.equal(qrBody.qr_data_url, qrBody.qrImageDataUrl);
    const pngBuf = Buffer.from(qrBody.qr_data_url.slice('data:image/png;base64,'.length), 'base64');
    assert.ok(pngBuf.length > 100, 'QR PNG must be non-trivial size');
    assert.deepEqual(pngBuf.subarray(0, 8), PNG_MAGIC, 'QR image must have valid PNG magic bytes');

    // 3) Attempting to send while qr_required is blocked with NOT_LOGGED_IN
    const blockedRes = await fetch(`${baseUrl}/api/zalo/test-send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ groupName: 'Lớp 9A', message: 'Không được gửi khi chưa login' }),
    });
    assert.equal(blockedRes.status, 502);
    const blockedBody = (await blockedRes.json()) as { errorCode: string };
    assert.equal(blockedBody.errorCode, 'NOT_LOGGED_IN');
    assert.equal(activeFakeZalo.getMessages().length, 0);

    // 4) Simulate phone scanning QR
    const scanRes = await fetch(`${baseUrl}/api/zalo/fake/qr-mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ action: 'scan', accountName: 'GV Nguyễn A' }),
    });
    assert.equal(scanRes.status, 200);

    // 5) Status transitions to connected and persists into zaloProfileDir
    const st2Res = await fetch(`${baseUrl}/api/zalo/status`, { headers: { Cookie: cookie } });
    assert.equal(st2Res.status, 200);
    const st2 = ((await st2Res.json()) as { status: { state: string; account_name: string } }).status;
    assert.equal(st2.state, 'connected');
    assert.equal(st2.account_name, 'GV Nguyễn A');
  } finally {
    await app1.close();
  }

  // Instance 2: Restart BOTH app AND a brand-new FakeZaloServer on the same port (scanApproved=false!)
  // The ONLY way app2 stays connected is via persisted cookie/localStorage inside zaloProfileDir.
  await activeFakeZalo.close();
  activeFakeZalo = await createFakeZaloServer({ port: fakePort, host: '127.0.0.1', requireQrAuth: true });
  activeFakeZalo.addGroup('Lớp 9A');
  assert.equal(activeFakeZalo.getAuthState().scanApproved, false);

  const app2 = createApp({
    port: 0,
    dataDir,
    zaloProfileDir,
    zaloMode: 'fake',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });

  try {
    const { port } = await app2.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const cookie = await apiLogin(baseUrl, creds.adminUsername, creds.adminPassword);

    const stRestartRes = await fetch(`${baseUrl}/api/zalo/status`, { headers: { Cookie: cookie } });
    assert.equal(stRestartRes.status, 200);
    const stRestart = ((await stRestartRes.json()) as { status: { state: string; hasProfile: boolean } }).status;
    assert.equal(stRestart.state, 'connected', 'Persistent profile must stay connected after server restart');
    assert.equal(stRestart.hasProfile, true);

    // Sending now succeeds
    const okSend = await fetch(`${baseUrl}/api/zalo/test-send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ groupName: 'Lớp 9A', message: 'Gửi sau khi restart' }),
    });
    assert.equal(okSend.status, 200);
    assert.equal(activeFakeZalo.getMessages('Lớp 9A').length, 1);

    // Explicit logout forces qr_required again
    const logoutRes = await fetch(`${baseUrl}/api/zalo/fake/qr-mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ action: 'logout' }),
    });
    assert.equal(logoutRes.status, 200);

    const stAfterLogoutRes = await fetch(`${baseUrl}/api/zalo/status`, { headers: { Cookie: cookie } });
    const stAfterLogout = ((await stAfterLogoutRes.json()) as { status: { state: string } }).status;
    assert.equal(stAfterLogout.state, 'qr_required', 'Logout must force QR login again');
  } finally {
    await app2.close();
  }
});

test('AC3: exact group matching blocks 0/partial/duplicate groups, saves screenshots, blocks path traversal', { timeout: 90_000 }, async (t) => {
  const dataDir = makeTempDir('nac-2c-match-data-');
  const zaloProfileDir = makeTempDir('nac-2c-match-prof-');
  const prevFakeZaloUrl = process.env.FAKE_ZALO_URL;
  const creds = { adminUsername: 'admin', adminPassword: 'MatchPassword!2026' };

  const fakeZalo = await createFakeZaloServer({ port: 0, host: '127.0.0.1' });
  fakeZalo.addGroup('Lớp 9A Nâng Cao'); // Partial match only!
  process.env.FAKE_ZALO_URL = fakeZalo.url;

  const app = createApp({
    port: 0,
    dataDir,
    zaloProfileDir,
    zaloMode: 'fake',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });

  t.after(async () => {
    await app.close().catch(() => {});
    await fakeZalo.close().catch(() => {});
    if (prevFakeZaloUrl === undefined) {
      delete process.env.FAKE_ZALO_URL;
    } else {
      process.env.FAKE_ZALO_URL = prevFakeZaloUrl;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(zaloProfileDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const cookie = await apiLogin(baseUrl, creds.adminUsername, creds.adminPassword);

  // 1) 0 matching groups -> GROUP_NOT_FOUND + screenshot saved + log failed
  const zeroRes = await fetch(`${baseUrl}/api/zalo/test-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ groupName: 'Nhóm Không Tồn Tại', message: 'Test 0 nhóm' }),
  });
  assert.equal(zeroRes.status, 422);
  const zeroBody = (await zeroRes.json()) as {
    errorCode: string;
    screenshotPath: string;
    screenshotUrl: string;
    log: SendLog;
  };
  assert.equal(zeroBody.errorCode, 'GROUP_NOT_FOUND');
  assert.ok(zeroBody.screenshotPath && zeroBody.screenshotPath.endsWith('.png'));
  assert.ok(fs.existsSync(path.join(app.config.screenshotsDir, zeroBody.screenshotPath)));
  assert.equal(zeroBody.log.status, 'failed');
  assert.equal(zeroBody.log.error_code, 'GROUP_NOT_FOUND');
  assert.equal(fakeZalo.getMessages().length, 0);

  // 2) Partial-only match ("Lớp 9A" when only "Lớp 9A Nâng Cao" exists) -> GROUP_NOT_FOUND
  const partialRes = await fetch(`${baseUrl}/api/zalo/test-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ groupName: 'Lớp 9A', message: 'Test gần giống' }),
  });
  assert.equal(partialRes.status, 422);
  const partialBody = (await partialRes.json()) as { errorCode: string; screenshotPath: string };
  assert.equal(partialBody.errorCode, 'GROUP_NOT_FOUND');
  assert.ok(fs.existsSync(path.join(app.config.screenshotsDir, partialBody.screenshotPath)));
  assert.equal(fakeZalo.getMessages().length, 0);

  // 3) Duplicate exact match groups -> AMBIGUOUS_GROUP
  const dupRes = await fetch(`${fakeZalo.url}/api/groups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ names: ['Lớp 9A', 'Lớp 9A'], allowDuplicates: true }),
  });
  assert.equal(dupRes.status, 201);

  const ambigRes = await fetch(`${baseUrl}/api/zalo/test-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ groupName: 'Lớp 9A', message: 'Test trùng tên' }),
  });
  assert.equal(ambigRes.status, 422);
  const ambigBody = (await ambigRes.json()) as {
    errorCode: string;
    screenshotPath: string;
    screenshotUrl: string;
    log: SendLog;
  };
  assert.equal(ambigBody.errorCode, 'AMBIGUOUS_GROUP');
  assert.equal(ambigBody.log.status, 'failed');
  assert.equal(ambigBody.log.error_code, 'AMBIGUOUS_GROUP');
  assert.ok(fs.existsSync(path.join(app.config.screenshotsDir, ambigBody.screenshotPath)));
  assert.equal(fakeZalo.getMessages().length, 0);

  // 4) Fetch saved error screenshot via authenticated API
  const imgRes = await fetch(`${baseUrl}${ambigBody.screenshotUrl}`, { headers: { Cookie: cookie } });
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get('content-type'), 'image/png');
  const imgBuf = Buffer.from(await imgRes.arrayBuffer());
  assert.deepEqual(imgBuf.subarray(0, 8), PNG_MAGIC);

  // 5) Path traversal attempts blocked
  const traversalPaths = [
    '/api/zalo/screenshots/..%2Fapp.db',
    '/api/zalo/screenshots/..%5Capp.db',
    '/api/zalo/screenshots/not-an-image.txt',
    '/api/zalo/screenshots/nonexistent.png',
  ];
  for (const p of traversalPaths) {
    const res = await fetch(`${baseUrl}${p}`, { headers: { Cookie: cookie } });
    assert.ok(res.status === 400 || res.status === 404, `Expected 400/404 for ${p}, got ${res.status}`);
  }
});

test('AC4 & Auth: test-send never modifies lessons, settings persist, logs filter accurately, all routes require auth', { timeout: 90_000 }, async (t) => {
  const dataDir = makeTempDir('nac-2c-logs-data-');
  const zaloProfileDir = makeTempDir('nac-2c-logs-prof-');
  const prevFakeZaloUrl = process.env.FAKE_ZALO_URL;
  const creds = { adminUsername: 'admin', adminPassword: 'LogsPassword!2026' };

  const fakeZalo = await createFakeZaloServer({ port: 0, host: '127.0.0.1' });
  fakeZalo.addGroup('Nhóm Test GV');
  fakeZalo.addGroup('Lớp 9A');
  fakeZalo.addGroup('Lớp 9B');
  process.env.FAKE_ZALO_URL = fakeZalo.url;

  const app = createApp({
    port: 0,
    dataDir,
    zaloProfileDir,
    zaloMode: 'fake',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });

  t.after(async () => {
    await app.close().catch(() => {});
    await fakeZalo.close().catch(() => {});
    if (prevFakeZaloUrl === undefined) {
      delete process.env.FAKE_ZALO_URL;
    } else {
      process.env.FAKE_ZALO_URL = prevFakeZaloUrl;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(zaloProfileDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  // 1) All Zalo endpoints return 401 when unauthenticated
  const protectedChecks: Array<[string, RequestInit?]> = [
    ['/api/zalo/status'],
    ['/api/zalo/qr'],
    ['/api/zalo/logs'],
    ['/api/zalo/settings'],
    ['/api/zalo/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ default_test_group_name: 'X' }) }],
    ['/api/zalo/test-send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ groupName: 'X', message: 'Y' }) }],
    ['/api/zalo/screenshots/test.png'],
    ['/api/zalo/fake/qr-mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'scan' }) }],
  ];
  for (const [endpoint, init] of protectedChecks) {
    const res = await fetch(`${baseUrl}${endpoint}`, init);
    assert.equal(res.status, 401, `Expected 401 for unauthenticated ${endpoint}`);
  }

  const cookie = await apiLogin(baseUrl, creds.adminUsername, creds.adminPassword);

  // 2) Settings save & retrieve
  const putSetRes = await fetch(`${baseUrl}/api/zalo/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ default_test_group_name: 'Nhóm Test GV' }),
  });
  assert.equal(putSetRes.status, 200);

  const getSetRes = await fetch(`${baseUrl}/api/zalo/settings`, { headers: { Cookie: cookie } });
  assert.equal(getSetRes.status, 200);
  const setData = (await getSetRes.json()) as { default_test_group_name: string };
  assert.equal(setData.default_test_group_name, 'Nhóm Test GV');

  // 3) Create 2 classes & 1 lesson
  const clsARes = await fetch(`${baseUrl}/api/classes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ name: '9A', zalo_group_name: 'Lớp 9A', default_end_time: '19:30' }),
  });
  const clsBRes = await fetch(`${baseUrl}/api/classes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ name: '9B', zalo_group_name: 'Lớp 9B', default_end_time: '20:00' }),
  });
  const clsA = ((await clsARes.json()) as { class: { id: number } }).class;
  const clsB = ((await clsBRes.json()) as { class: { id: number } }).class;
  const lessonBefore = insertSampleLesson(app, clsA.id);

  // 4) Test-send to valid group -> succeeds, writes is_test=1 & lesson_id=null, leaves lessons untouched
  const testOkRes = await fetch(`${baseUrl}/api/zalo/test-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ groupName: 'Nhóm Test GV', message: 'Xin chào nhóm test!' }),
  });
  assert.equal(testOkRes.status, 200);
  assert.equal(fakeZalo.getMessages('Nhóm Test GV').length, 1);

  // Also test-send associated with classB (failed) & classA (sent)
  const failClassBRes = await fetch(`${baseUrl}/api/zalo/test-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ groupName: 'Nhóm Sai Tên', message: 'Sẽ thất bại', classId: clsB.id }),
  });
  assert.equal(failClassBRes.status, 422);

  // Send lesson for classA (non-test sent log)
  const sendLessonRes = await fetch(`${baseUrl}/api/lessons/${lessonBefore.id}/send`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(sendLessonRes.status, 200);

  // Confirm test-send created lesson_id=null records and didn't add extra lessons
  const totalLessons = (app.db.prepare('SELECT COUNT(*) AS cnt FROM lessons').get() as { cnt: number }).cnt;
  assert.equal(totalLessons, 1);

  // 5) Filter logs accurately
  const sentLogs = ((await (await fetch(`${baseUrl}/api/zalo/logs?status=sent`, { headers: { Cookie: cookie } })).json()) as { logs: SendLog[] }).logs;
  assert.equal(sentLogs.length, 2);

  const failedLogs = ((await (await fetch(`${baseUrl}/api/zalo/logs?status=failed`, { headers: { Cookie: cookie } })).json()) as { logs: SendLog[] }).logs;
  assert.equal(failedLogs.length, 1);
  assert.equal(failedLogs[0].class_id, clsB.id);

  const classALogs = ((await (await fetch(`${baseUrl}/api/zalo/logs?classId=${clsA.id}`, { headers: { Cookie: cookie } })).json()) as { logs: Array<SendLog & { class_name: string | null }> }).logs;
  assert.equal(classALogs.length, 1);
  assert.equal(classALogs[0].class_name, '9A');

  const testOnlyLogs = ((await (await fetch(`${baseUrl}/api/zalo/logs?isTest=true`, { headers: { Cookie: cookie } })).json()) as { logs: SendLog[] }).logs;
  assert.equal(testOnlyLogs.length, 2);
  assert.ok(testOnlyLogs.every((l) => l.is_test === true && l.lesson_id === null));

  const lessonOnlyLogs = ((await (await fetch(`${baseUrl}/api/zalo/logs?isTest=false`, { headers: { Cookie: cookie } })).json()) as { logs: SendLog[] }).logs;
  assert.equal(lessonOnlyLogs.length, 1);
  assert.equal(lessonOnlyLogs[0].lesson_id, lessonBefore.id);
});

test('RealZaloSender validates empty inputs without opening browser or touching chat.zalo.me', async () => {
  const realSender = createRealZaloSender({
    profileDir: path.join(os.tmpdir(), 'nac-unused-real-prof'),
    screenshotsDir: path.join(os.tmpdir(), 'nac-unused-real-shots'),
    now: () => new Date(),
    logger: createLogger(true),
  });

  const emptyGroup = await realSender.sendMessage({ groupName: '   ', message: 'Hello' });
  assert.equal(emptyGroup.ok, false);
  assert.equal(emptyGroup.mode, 'real');
  assert.equal(emptyGroup.error_code, 'GROUP_NOT_FOUND');

  const emptyMsg = await realSender.testSend({ groupName: 'Lớp 9A', message: '   ' });
  assert.equal(emptyMsg.ok, false);
  assert.equal(emptyMsg.mode, 'real');
  assert.equal(emptyMsg.error_code, 'SEND_FAILED');

  await realSender.close?.();
});

test('normalizeGroupName handles Unicode NFC/NFD, NBSP, and zero-width chars while staying case-sensitive & exact', () => {
  const nfc = 'SAT thủ 3AM'.normalize('NFC');
  const nfd = 'SAT thủ 3AM'.normalize('NFD');
  const withHidden = '  SAT\u00A0thủ\u200B  3AM\uFEFF ';

  assert.equal(normalizeGroupName(nfd), nfc);
  assert.equal(normalizeGroupName(withHidden), nfc);
  assert.equal(normalizeGroupName(nfc), nfc);

  // Must remain case-sensitive and never partial-match
  assert.notEqual(normalizeGroupName('sat thủ 3am'), nfc);
  assert.notEqual(normalizeGroupName('SAT thủ 3AM Pro'), nfc);
});
