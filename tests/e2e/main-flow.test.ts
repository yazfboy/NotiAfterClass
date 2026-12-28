import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../server/src/app.js';
import { createFakeZaloServer } from '../../server/src/modules/zalo/index.js';
import type { Lesson, SendLog } from '../../shared/src/contracts.js';

const FIXTURE_XLSX = path.resolve(process.cwd(), 'fixtures', 'sample-lessons.xlsx');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function extractCookiePair(setCookieHeader: string | null): string {
  assert.ok(setCookieHeader, 'Expected Set-Cookie header');
  const firstPart = setCookieHeader.split(';')[0]?.trim();
  assert.ok(firstPart && firstPart.includes('='), 'Expected valid cookie key=value');
  return firstPart;
}

function normalizeText(value: string): string {
  return value.replace(/\r\n/g, '\n').trim();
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

test('Phase 1B E2E main flow: login, create class, upload xlsx, preview, send via real Playwright Chromium to Fake Zalo Web, persist across restart, and block duplicates', { timeout: 120_000 }, async (t) => {
  const dataDir = makeTempDir('nac-e2e-1b-');
  const prevFakeZaloUrl = process.env.FAKE_ZALO_URL;
  const creds = { adminUsername: 'admin', adminPassword: 'E2ePassword!2026' };

  assert.ok(fs.existsSync(FIXTURE_XLSX), 'fixtures/sample-lessons.xlsx must exist');

  // Start standalone Fake Zalo Web server
  const fakeZalo = await createFakeZaloServer({ port: 0, host: '127.0.0.1' });
  fakeZalo.addGroup('Lớp 9A');
  fakeZalo.addGroup('Lớp 9A Nâng Cao'); // Distractor to confirm exact matching

  process.env.FAKE_ZALO_URL = fakeZalo.url;

  const browser = await chromium.launch({ headless: true });

  t.after(async () => {
    await browser.close().catch(() => {});
    await fakeZalo.close().catch(() => {});
    if (prevFakeZaloUrl === undefined) {
      delete process.env.FAKE_ZALO_URL;
    } else {
      process.env.FAKE_ZALO_URL = prevFakeZaloUrl;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  let lesson1Id = 0;
  let lesson1SentAt = '';
  let lesson1Preview = '';
  let lesson2Id = 0;

  // --- Phase 1: First server instance + full UI flow ---
  const app1 = createApp({
    port: 0,
    dataDir,
    zaloMode: 'fake',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });

  try {
    const { port } = await app1.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      await page.goto(baseUrl, { waitUntil: 'networkidle' });

      // 1) Login via Web UI
      await page.locator('#login-username').fill(creds.adminUsername);
      await page.locator('#login-password').fill(creds.adminPassword);
      await page.locator('button[type="submit"]').click();

      await page.getByRole('heading', { name: /Quản lý lớp học/i }).waitFor({ timeout: 10_000 });

      // 2) Create class 9A -> Zalo group "Lớp 9A"
      await page.getByRole('button', { name: '+ Thêm lớp học' }).click();
      await page.locator('#class-name').fill('9A');
      await page.locator('#zalo-group-name').fill('Lớp 9A');
      await page.locator('#default-end-time').fill('19:30');
      await page.locator('#grace-minutes').fill('15');
      await page.getByRole('button', { name: 'Tạo lớp học' }).click();

      await page.locator('.alert-success').waitFor({ timeout: 10_000 });
      assert.ok(await page.getByText('Lớp 9A', { exact: true }).isVisible());

      // 3) Upload fixtures/sample-lessons.xlsx
      await page.getByRole('button', { name: 'Nhập Excel' }).click();
      await page.locator('[data-testid="excel-file-input"]').setInputFiles(FIXTURE_XLSX);
      await page.locator('[data-testid="excel-upload-button"]').click();

      await page.locator('[data-testid="excel-upload-summary"]').waitFor({ timeout: 10_000 });
      assert.equal((await page.locator('[data-testid="summary-inserted"]').textContent())?.trim(), '2');
      assert.equal((await page.locator('[data-testid="summary-updated"]').textContent())?.trim(), '0');
      assert.equal((await page.locator('[data-testid="summary-skipped"]').textContent())?.trim(), '0');
      assert.equal((await page.locator('[data-testid="summary-errors"]').textContent())?.trim(), '0');

      // 4) Queue view: verify 2 lessons & conditional rendering (hide empty homework/notes)
      await page.getByRole('button', { name: 'Hàng đợi' }).click();

      const cookie1 = await apiLogin(baseUrl, creds.adminUsername, creds.adminPassword);
      const lessonsRes = await fetch(`${baseUrl}/api/lessons`, { headers: { Cookie: cookie1 } });
      assert.equal(lessonsRes.status, 200);
      const { lessons } = (await lessonsRes.json()) as { lessons: Lesson[] };
      assert.equal(lessons.length, 2, 'Expected 2 lessons imported from fixture');

      const lesson1 = lessons.find((l) => l.lesson_date === '2026-12-28');
      const lesson2 = lessons.find((l) => l.lesson_date === '2026-12-29');
      assert.ok(lesson1 && lesson2, 'Expected both sample lesson dates');
      lesson1Id = lesson1.id;
      lesson2Id = lesson2.id;

      await page.locator(`[data-testid="lesson-card-${lesson1Id}"]`).waitFor({ timeout: 10_000 });
      lesson1Preview = normalizeText(
        (await page.locator(`[data-testid="lesson-preview-${lesson1Id}"]`).textContent()) ?? '',
      );
      const lesson2Preview = normalizeText(
        (await page.locator(`[data-testid="lesson-preview-${lesson2Id}"]`).textContent()) ?? '',
      );

      // Lesson 1 has full content
      assert.match(lesson1Preview, /Lớp 9A/);
      assert.match(lesson1Preview, /Định lý Viète/);
      assert.match(lesson1Preview, /Bài tập về nhà:.*Bài 6–10 trang 45/);
      assert.match(lesson1Preview, /Lời dặn:.*Mang thước kẻ buổi sau nhé!/);

      // Lesson 2 hides empty homework and notes completely
      assert.match(lesson2Preview, /Lớp 9A/);
      assert.match(lesson2Preview, /Luyện tập phương trình bậc hai/);
      assert.doesNotMatch(lesson2Preview, /Bài tập/i);
      assert.doesNotMatch(lesson2Preview, /Lời dặn/i);
      assert.doesNotMatch(lesson2Preview, /undefined|null/i);

      // 5) Click "Gửi ngay" on Lesson 1 -> real Playwright Chromium sends to Fake Zalo Web
      await page.locator(`[data-testid="send-lesson-${lesson1Id}"]`).click();
      await page.waitForFunction(
        (id: number) => {
          const card = document.querySelector(`[data-testid="lesson-card-${id}"]`);
          return card?.getAttribute('data-lesson-status') === 'sent';
        },
        lesson1Id,
        { timeout: 30_000 },
      );

      assert.equal(
        (await page.locator(`[data-testid="lesson-status-${lesson1Id}"]`).textContent())?.trim(),
        'Đã gửi',
      );
      assert.equal(await page.locator(`[data-testid="send-lesson-${lesson1Id}"]`).isDisabled(), true);

      // Verify Fake Zalo Web recorded EXACTLY 1 message in exact group "Lớp 9A"
      const fakeMsgs = fakeZalo.getMessages();
      assert.equal(fakeMsgs.length, 1, 'Fake Zalo Web must have exactly 1 message after sending Lesson 1');
      assert.equal(fakeMsgs[0].groupName, 'Lớp 9A');
      assert.equal(normalizeText(fakeMsgs[0].text), lesson1Preview);
      assert.equal(fakeZalo.getMessages('Lớp 9A Nâng Cao').length, 0);

      // Record sent_at before reload/restart
      const l1AfterSendRes = await fetch(`${baseUrl}/api/lessons/${lesson1Id}`, {
        headers: { Cookie: cookie1 },
      });
      const l1AfterSend = ((await l1AfterSendRes.json()) as { lesson: Lesson }).lesson;
      assert.equal(l1AfterSend.status, 'sent');
      assert.ok(l1AfterSend.sent_at);
      lesson1SentAt = l1AfterSend.sent_at!;

      // 6) Reload page -> status stays sent & send button stays disabled
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'Hàng đợi' }).click();
      await page.locator(`[data-testid="lesson-card-${lesson1Id}"]`).waitFor({ timeout: 10_000 });
      assert.equal(
        await page.locator(`[data-testid="lesson-card-${lesson1Id}"]`).getAttribute('data-lesson-status'),
        'sent',
      );
      assert.equal(await page.locator(`[data-testid="send-lesson-${lesson1Id}"]`).isDisabled(), true);
    } finally {
      await context.close();
    }
  } finally {
    await app1.close();
  }

  // --- Phase 2: Restart server on the same dataDir -> verify persistence & anti-duplicate ---
  const app2 = createApp({
    port: 0,
    dataDir,
    zaloMode: 'fake',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });

  try {
    const { port } = await app2.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const cookie2 = await apiLogin(baseUrl, creds.adminUsername, creds.adminPassword);

    // 7) Verify persistence via restarted UI
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    try {
      await page.goto(baseUrl, { waitUntil: 'networkidle' });
      await page.locator('#login-username').fill(creds.adminUsername);
      await page.locator('#login-password').fill(creds.adminPassword);
      await page.locator('button[type="submit"]').click();
      await page.getByRole('heading', { name: /Quản lý lớp học/i }).waitFor({ timeout: 10_000 });

      await page.getByRole('button', { name: 'Hàng đợi' }).click();
      await page.locator(`[data-testid="lesson-card-${lesson1Id}"]`).waitFor({ timeout: 10_000 });
      assert.equal(
        await page.locator(`[data-testid="lesson-card-${lesson1Id}"]`).getAttribute('data-lesson-status'),
        'sent',
      );
    } finally {
      await context.close();
    }

    // Verify send_logs persisted 1 sent record
    const logsRes = await fetch(`${baseUrl}/api/zalo/logs?lessonId=${lesson1Id}`, {
      headers: { Cookie: cookie2 },
    });
    assert.equal(logsRes.status, 200);
    const { logs } = (await logsRes.json()) as { logs: SendLog[] };
    assert.equal(logs.length, 1);
    assert.equal(logs[0].status, 'sent');
    assert.equal(logs[0].zalo_group_name, 'Lớp 9A');
    assert.equal(logs[0].mode, 'fake');
    assert.equal(logs[0].is_test, false);
    assert.equal(normalizeText(logs[0].message), lesson1Preview);

    // 8a) Sending already-sent Lesson 1 again is blocked (409)
    const resendRes = await fetch(`${baseUrl}/api/lessons/${lesson1Id}/send`, {
      method: 'POST',
      headers: { Cookie: cookie2 },
    });
    assert.equal(resendRes.status, 409);
    assert.equal(fakeZalo.getMessages().length, 1);

    // 8b) Re-uploading fixtures/sample-lessons.xlsx skips sent Lesson 1
    const fileBuf = fs.readFileSync(FIXTURE_XLSX);
    const formData = new FormData();
    formData.append(
      'file',
      new Blob([fileBuf], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      'sample-lessons.xlsx',
    );
    const reuploadRes = await fetch(`${baseUrl}/api/excel/upload`, {
      method: 'POST',
      headers: { Cookie: cookie2 },
      body: formData,
    });
    assert.equal(reuploadRes.status, 200);
    const reuploadData = (await reuploadRes.json()) as {
      inserted: number;
      updated: number;
      skippedSent: number;
      errors: unknown[];
    };
    assert.equal(reuploadData.inserted, 0);
    assert.equal(reuploadData.updated, 1);
    assert.equal(reuploadData.skippedSent, 1);
    assert.equal(reuploadData.errors.length, 0);

    const l1CheckRes = await fetch(`${baseUrl}/api/lessons/${lesson1Id}`, {
      headers: { Cookie: cookie2 },
    });
    const l1Check = ((await l1CheckRes.json()) as { lesson: Lesson }).lesson;
    assert.equal(l1Check.status, 'sent');
    assert.equal(l1Check.sent_at, lesson1SentAt);

    // 8c) Two concurrent send requests for Lesson 2: exactly 1 succeeds (200), 1 blocked (409)
    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/lessons/${lesson2Id}/send`, {
        method: 'POST',
        headers: { Cookie: cookie2 },
      }),
      fetch(`${baseUrl}/api/lessons/${lesson2Id}/send`, {
        method: 'POST',
        headers: { Cookie: cookie2 },
      }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], `Expected [200, 409] for concurrent sends, got ${JSON.stringify(statuses)}`);

    // Total messages on Fake Zalo Web must be EXACTLY 2 (1 for lesson 1, 1 for lesson 2)
    const finalMsgs = fakeZalo.getMessages();
    assert.equal(finalMsgs.length, 2, 'Fake Zalo Web must contain exactly 2 messages total');
    assert.equal(finalMsgs.filter((m) => m.groupName === 'Lớp 9A').length, 2);

    // Verify send_logs has 1 sent log for lesson 2
    const logs2Res = await fetch(`${baseUrl}/api/zalo/logs?lessonId=${lesson2Id}`, {
      headers: { Cookie: cookie2 },
    });
    const { logs: logs2 } = (await logs2Res.json()) as { logs: SendLog[] };
    assert.equal(logs2.length, 1);
    assert.equal(logs2[0].status, 'sent');
  } finally {
    await app2.close();
  }
});

test('FakeZaloSender enforces exact group match (GROUP_NOT_FOUND & AMBIGUOUS_GROUP)', { timeout: 60_000 }, async (t) => {
  const dataDir = makeTempDir('nac-e2e-exact-');
  const prevFakeZaloUrl = process.env.FAKE_ZALO_URL;
  const creds = { adminUsername: 'admin', adminPassword: 'ExactPassword!123' };

  const fakeZalo = await createFakeZaloServer({ port: 0, host: '127.0.0.1' });
  fakeZalo.addGroup('Lớp 9A Nâng Cao'); // Only a partial match, NOT exact "Lớp 9A"
  process.env.FAKE_ZALO_URL = fakeZalo.url;

  const app = createApp({
    port: 0,
    dataDir,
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
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const cookie = await apiLogin(baseUrl, creds.adminUsername, creds.adminPassword);

  // Create class 9A expecting exact group "Lớp 9A"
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

  const fileBuf = fs.readFileSync(FIXTURE_XLSX);
  const formData = new FormData();
  formData.append(
    'file',
    new Blob([fileBuf], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    'sample-lessons.xlsx',
  );
  const upRes = await fetch(`${baseUrl}/api/excel/upload`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: formData,
  });
  assert.equal(upRes.status, 200);
  const { lessons } = (await upRes.json()) as { lessons: Lesson[] };
  const targetId = lessons[0].id;

  // 1) Partial-only match -> GROUP_NOT_FOUND (422), lesson marked failed, 0 messages sent
  const missingRes = await fetch(`${baseUrl}/api/lessons/${targetId}/send`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(missingRes.status, 422);
  const missingBody = (await missingRes.json()) as { code: string; lesson: Lesson };
  assert.equal(missingBody.code, 'GROUP_NOT_FOUND');
  assert.equal(missingBody.lesson.status, 'failed');
  assert.equal(fakeZalo.getMessages().length, 0);

  // 2) Duplicate exact-match groups -> AMBIGUOUS_GROUP (422), 0 messages sent
  const dupSeed = await fetch(`${fakeZalo.url}/api/groups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ names: ['Lớp 9A', 'Lớp 9A'], allowDuplicates: true }),
  });
  assert.equal(dupSeed.status, 201);

  const ambigRes = await fetch(`${baseUrl}/api/lessons/${targetId}/send`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(ambigRes.status, 422);
  const ambigBody = (await ambigRes.json()) as { code: string; lesson: Lesson };
  assert.equal(ambigBody.code, 'AMBIGUOUS_GROUP');
  assert.equal(ambigBody.lesson.status, 'failed');
  assert.equal(fakeZalo.getMessages().length, 0);
});
