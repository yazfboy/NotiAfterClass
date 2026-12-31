import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { chromium, type Page } from 'playwright';
import { createApp } from '../../server/src/app.js';
import { createFakeZaloServer } from '../../server/src/modules/zalo/index.js';
import type { Lesson, SendLog } from '../../shared/src/contracts.js';

const NAV_TABS = ['Hàng đợi', 'Nhập Excel', 'Lớp học', 'Template', 'Kết nối Zalo & Nhật ký'] as const;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function normalizeText(value: string): string {
  return value.replace(/\r\n/g, '\n').trim();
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

async function createMultiSheetWorkbook(filePath: string): Promise<void> {
  const wb = new ExcelJS.Workbook();

  // Sheet 9A: custom headers on row 2, title banner on row 1, 2 slots on 2026-12-28
  const ws9A = wb.addWorksheet('9A');
  ws9A.addRow(['Sổ theo dõi học tập lớp 9A']);
  ws9A.addRow(['Ngày dạy', 'Tiết/Ca', 'Chủ đề bài học', 'BTVN giao', 'Ghi chú GV', 'Tan học']);
  ws9A.addRow(['2026-12-28', 1, 'Hàm số bậc hai', 'Bài 1–5 trang 30', 'Ôn tập kỹ nhé', '19:30']);
  ws9A.addRow(['2026-12-28', 2, 'Luyện tập đồ thị', 'Vẽ đồ thị bài 7', '', '19:30']);

  // Sheet 9B: same custom header layout on row 2, 1 slot on 2026-12-28
  const ws9B = wb.addWorksheet('9B');
  ws9B.addRow(['Sổ theo dõi học tập lớp 9B']);
  ws9B.addRow(['Ngày dạy', 'Tiết/Ca', 'Chủ đề bài học', 'BTVN giao', 'Ghi chú GV', 'Tan học']);
  ws9B.addRow(['2026-12-28', 1, 'Hệ phương trình', 'Bài 3 trang 18', 'Mang máy tính cầm tay', '19:30']);

  await wb.xlsx.writeFile(filePath);
}

async function checkNoHorizontalOverflow(page: Page, viewport: { width: number; height: number }, label: string): Promise<void> {
  await page.setViewportSize(viewport);
  await page.waitForTimeout(150);
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 2,
    `Horizontal overflow at ${label} (${viewport.width}x${viewport.height}): scrollWidth=${metrics.scrollWidth}, clientWidth=${metrics.clientWidth}`,
  );
}

test(
  'Phase 3 Full-Goal E2E: auth matrix, 2 classes + custom template, multi-sheet mapping, edit/postpone, VN scheduler tick, manual approval, re-upload anti-duplicate, restart log verification, responsive desktop/mobile, and no secret leaks',
  { timeout: 180_000 },
  async (t) => {
    const dataDir = makeTempDir('nac-full-goal-data-');
    const zaloProfileDir = makeTempDir('nac-full-goal-profile-');
    const xlsxDir = makeTempDir('nac-full-goal-xlsx-');
    const xlsxPath = path.join(xlsxDir, 'multi-sheet-custom.xlsx');
    await createMultiSheetWorkbook(xlsxPath);

    const prevFakeZaloUrl = process.env.FAKE_ZALO_URL;
    const creds = {
      adminUsername: 'fullgoal-admin',
      adminPassword: 'UltraSecret!Pass2026#XZ',
    };

    const fakeZalo = await createFakeZaloServer({ port: 0, host: '127.0.0.1' });
    fakeZalo.addGroup('Lớp 9A');
    fakeZalo.addGroup('Lớp 9B');
    fakeZalo.addGroup('Lớp 9A Nâng Cao'); // Distractor group — must NEVER receive messages
    process.env.FAKE_ZALO_URL = fakeZalo.url;

    const browser = await chromium.launch({ headless: true });

    // Capture server logs to assert secrets (password, cookies, session tokens) never leak
    const capturedLogs: string[] = [];
    const origLog = console.log;
    const origWarn = console.warn;
    const origError = console.error;
    const recordLog = (...args: unknown[]) => {
      capturedLogs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    };
    console.log = recordLog;
    console.warn = recordLog;
    console.error = recordLog;

    const capturedSessionCookies: string[] = [];

    t.after(async () => {
      console.log = origLog;
      console.warn = origWarn;
      console.error = origError;
      await browser.close().catch(() => {});
      await fakeZalo.close().catch(() => {});
      if (prevFakeZaloUrl === undefined) {
        delete process.env.FAKE_ZALO_URL;
      } else {
        process.env.FAKE_ZALO_URL = prevFakeZaloUrl;
      }
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(zaloProfileDir, { recursive: true, force: true });
      fs.rmSync(xlsxDir, { recursive: true, force: true });
    });

    // Controlled Vietnam clock: start morning of 2026-12-28 (before any class ends)
    let currentNow = new Date('2026-12-28T10:00:00+07:00');
    const nowFn = () => currentNow;

    let lesson9ASlot1Id = 0;
    let lesson9ASlot2Id = 0;
    let lesson9BSlot1Id = 0;
    let lesson9ASlot1SentAt = '';
    let lesson9BSlot1SentAt = '';

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];

    function attachPageMonitors(page: Page) {
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          const text = msg.text();
          // Ignore browser's expected 401 console log for initial unauthenticated /api/auth/me check
          if (/status of 401/i.test(text)) return;
          consoleErrors.push(text);
        }
      });
      page.on('pageerror', (err) => {
        pageErrors.push(err.message);
      });
      page.on('response', (res) => {
        if (res.status() >= 500) {
          serverErrors.push(`${res.status()} ${res.url()}`);
        }
      });
    }

    // --- PART 1: First server instance ---
    const app1 = createApp({
      port: 0,
      dataDir,
      zaloProfileDir,
      zaloMode: 'fake',
      disableScheduler: true,
      silentLogs: false,
      now: nowFn,
      ...creds,
    });

    try {
      const { port } = await app1.start();
      const baseUrl = `http://127.0.0.1:${port}`;

      // 1) Auth 401 matrix for all routes introduced in 2A/2B/2C
      const protectedEndpoints: Array<{ method: string; path: string }> = [
        { method: 'GET', path: '/api/excel/template' },
        { method: 'GET', path: '/api/excel/presets' },
        { method: 'POST', path: '/api/excel/inspect' },
        { method: 'POST', path: '/api/excel/preview' },
        { method: 'POST', path: '/api/excel/upload' },
        { method: 'GET', path: '/api/lessons' },
        { method: 'POST', path: '/api/lessons/1/send' },
        { method: 'POST', path: '/api/lessons/1/postpone' },
        { method: 'POST', path: '/api/lessons/1/resume' },
        { method: 'POST', path: '/api/lessons/1/cancel' },
        { method: 'POST', path: '/api/lessons/1/approve' },
        { method: 'POST', path: '/api/lessons/1/retry' },
        { method: 'GET', path: '/api/templates' },
        { method: 'POST', path: '/api/templates/preview' },
        { method: 'GET', path: '/api/scheduler/status' },
        { method: 'POST', path: '/api/scheduler/tick' },
        { method: 'GET', path: '/api/zalo/status' },
        { method: 'GET', path: '/api/zalo/qr' },
        { method: 'POST', path: '/api/zalo/test-send' },
        { method: 'GET', path: '/api/zalo/logs' },
        { method: 'GET', path: '/api/zalo/settings' },
        { method: 'GET', path: '/api/zalo/screenshots/test.png' },
      ];

      for (const ep of protectedEndpoints) {
        const res = await fetch(`${baseUrl}${ep.path}`, { method: ep.method });
        assert.equal(res.status, 401, `${ep.method} ${ep.path} must return 401 when unauthenticated`);
      }

      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      attachPageMonitors(page);

      try {
        // 2) Login via real Chromium UI
        await page.goto(baseUrl, { waitUntil: 'networkidle' });
        await page.locator('#login-username').fill(creds.adminUsername);
        await page.locator('#login-password').fill(creds.adminPassword);
        await page.locator('button[type="submit"]').click();
        await page.getByRole('heading', { name: /Quản lý lớp học/i }).waitFor({ timeout: 10_000 });

        // Capture cookie for secret leak verification
        const browserCookies = await context.cookies(baseUrl);
        for (const c of browserCookies) {
          if (c.name === 'nac_session' && c.value) {
            capturedSessionCookies.push(c.value);
          }
        }

        // Verify all 5 nav tabs are present
        for (const tabLabel of NAV_TABS) {
          assert.ok(
            await page.getByRole('button', { name: tabLabel, exact: true }).isVisible(),
            `Nav tab "${tabLabel}" should be visible`,
          );
        }

        // 3) Create 2 classes via UI: 9A (auto) & 9B (manual approval)
        await page.getByRole('button', { name: '+ Thêm lớp học' }).click();
        await page.locator('#class-name').fill('9A');
        await page.locator('#zalo-group-name').fill('Lớp 9A');
        await page.locator('#default-end-time').fill('19:30');
        await page.locator('#grace-minutes').fill('15');
        await page.getByRole('button', { name: 'Tạo lớp học' }).click();
        await page.getByText('Đã thêm lớp "9A".').waitFor({ timeout: 10_000 });

        await page.getByRole('button', { name: '+ Thêm lớp học' }).click();
        await page.locator('#class-name').fill('9B');
        await page.locator('#zalo-group-name').fill('Lớp 9B');
        await page.locator('#default-end-time').fill('19:30');
        await page.locator('#grace-minutes').fill('15');
        await page.getByLabel('Chờ duyệt tay trước khi gửi').check();
        await page.getByRole('button', { name: 'Tạo lớp học' }).click();
        await page.getByText('Đã thêm lớp "9B".').waitFor({ timeout: 10_000 });

        // 4) Template tab: create custom template for class 9A with conditionals
        await page.getByRole('button', { name: 'Template', exact: true }).click();
        await page.locator('[data-testid="template-form"]').waitFor({ timeout: 10_000 });
        await page.locator('#tpl-scope').selectOption({ label: 'Riêng lớp: 9A (Lớp 9A)' });
        await page.locator('#tpl-name').fill('Mẫu riêng lớp 9A');
        await page.locator('#tpl-body').fill(
          [
            '[TỔNG KẾT RIÊNG 9A] Ngày {{lesson_date}}',
            'Kiến thức: {{topic}}',
            '{{#if homework}}BTVN 9A: {{homework}}{{/if}}',
            '{{#if notes}}Lưu ý 9A: {{notes}}{{/if}}',
          ].join('\n'),
        );
        await page.locator('[data-testid="template-save-button"]').click();
        await page.locator('.alert-success').waitFor({ timeout: 10_000 });

        // 5) Excel tab: upload multi-sheet workbook, headerRow=2, map custom columns, preview, import
        await page.getByRole('button', { name: 'Nhập Excel', exact: true }).click();
        const initialInspect1 = page.waitForResponse(
          (res) => res.url().includes('/api/excel/inspect') && res.status() === 200,
        );
        await page.locator('[data-testid="excel-file-input"]').setInputFiles(xlsxPath);
        await initialInspect1;
        await page.locator('[data-testid="excel-mode-select"]').waitFor({ timeout: 10_000 });
        await page.locator('[data-testid="excel-mode-select"]').selectOption('multi_sheet');

        // Ensure header row is 2 (trigger inspect only if auto-detect didn't already select 2)
        if ((await page.locator('[data-testid="excel-header-row-input"]').inputValue()) !== '2') {
          const inspectPromise = page.waitForResponse(
            (res) => res.url().includes('/api/excel/inspect') && res.status() === 200,
          );
          await page.locator('[data-testid="excel-header-row-input"]').fill('2');
          await inspectPromise;
        }
        await page.locator('[data-testid="excel-map-lesson_date"] option[value="Ngày dạy"]').waitFor({
          state: 'attached',
          timeout: 10_000,
        });

        await page.locator('[data-testid="excel-map-lesson_date"]').selectOption('Ngày dạy');
        await page.locator('[data-testid="excel-map-slot_index"]').selectOption('Tiết/Ca');
        await page.locator('[data-testid="excel-map-topic"]').selectOption('Chủ đề bài học');
        await page.locator('[data-testid="excel-map-homework"]').selectOption('BTVN giao');
        await page.locator('[data-testid="excel-map-notes"]').selectOption('Ghi chú GV');
        await page.locator('[data-testid="excel-map-end_time"]').selectOption('Tan học');

        // Preview first: 3 new, 0 errors
        await page.locator('[data-testid="excel-preview-button"]').click();
        await page.locator('[data-testid="excel-preview-summary"]').waitFor({ timeout: 15_000 });
        assert.equal((await page.locator('[data-testid="preview-new"]').textContent())?.trim(), '3');
        assert.equal((await page.locator('[data-testid="preview-errors"]').textContent())?.trim(), '0');

        // Import into queue
        await page.locator('[data-testid="excel-upload-button"]').click();
        await page.locator('[data-testid="excel-upload-summary"]').waitFor({ timeout: 15_000 });
        assert.equal((await page.locator('[data-testid="summary-inserted"]').textContent())?.trim(), '3');
        assert.equal((await page.locator('[data-testid="summary-errors"]').textContent())?.trim(), '0');

        // 6) Queue tab: identify lessons, edit 9A slot 1, postpone 9A slot 2
        const cookie1 = await apiLogin(baseUrl, creds.adminUsername, creds.adminPassword);
        capturedSessionCookies.push(cookie1.split('=')[1]);
        const listRes = await fetch(`${baseUrl}/api/lessons`, { headers: { Cookie: cookie1 } });
        assert.equal(listRes.status, 200);
        const { lessons } = (await listRes.json()) as { lessons: Lesson[] };
        assert.equal(lessons.length, 3, 'Expected 3 lessons imported from multi-sheet workbook');

        const l9A1 = lessons.find((l) => l.class_name === '9A' && l.slot_index === 1);
        const l9A2 = lessons.find((l) => l.class_name === '9A' && l.slot_index === 2);
        const l9B1 = lessons.find((l) => l.class_name === '9B' && l.slot_index === 1);
        assert.ok(l9A1 && l9A2 && l9B1, 'Expected 9A slot 1, 9A slot 2, and 9B slot 1');
        lesson9ASlot1Id = l9A1.id;
        lesson9ASlot2Id = l9A2.id;
        lesson9BSlot1Id = l9B1.id;

        await page.getByRole('button', { name: 'Hàng đợi', exact: true }).click();
        await page.locator(`[data-testid="lesson-card-${lesson9ASlot1Id}"]`).waitFor({ timeout: 10_000 });

        // Edit 9A slot 1: update topic & homework, clear notes (verify conditional hide works)
        await page.locator(`[data-testid="edit-lesson-${lesson9ASlot1Id}"]`).click();
        await page.locator(`[data-testid="edit-form-${lesson9ASlot1Id}"]`).waitFor({ timeout: 5_000 });
        await page.locator(`#edit-topic-${lesson9ASlot1Id}`).fill('Định lý Viète nâng cao');
        await page.locator(`#edit-homework-${lesson9ASlot1Id}`).fill('Bài 6–10 trang 45');
        await page.locator(`#edit-notes-${lesson9ASlot1Id}`).fill('');
        await page.locator(`[data-testid="save-edit-${lesson9ASlot1Id}"]`).click();
        await page.locator(`[data-testid="edit-form-${lesson9ASlot1Id}"]`).waitFor({ state: 'detached', timeout: 10_000 });

        const editedPreview = normalizeText(
          (await page.locator(`[data-testid="lesson-preview-${lesson9ASlot1Id}"]`).textContent()) ?? '',
        );
        assert.match(editedPreview, /\[TỔNG KẾT RIÊNG 9A\]/);
        assert.match(editedPreview, /Định lý Viète nâng cao/);
        assert.match(editedPreview, /BTVN 9A:\s*Bài 6–10 trang 45/);
        assert.doesNotMatch(editedPreview, /Lưu ý 9A:/);

        // Postpone 9A slot 2
        await page.locator(`[data-testid="postpone-lesson-${lesson9ASlot2Id}"]`).click();
        await page.waitForFunction(
          (id: number) =>
            document.querySelector(`[data-testid="lesson-card-${id}"]`)?.getAttribute('data-lesson-status') === 'postponed',
          lesson9ASlot2Id,
          { timeout: 10_000 },
        );

        // 7) Advance Vietnam clock to exact send time (19:30 + 15m = 19:45:00+07:00) & trigger scheduler tick via UI
        currentNow = new Date('2026-12-28T19:45:00+07:00');
        await page.locator('[data-testid="scheduler-tick-button"]').click();

        // Wait for 9A slot 1 auto-sent AND 9B slot 1 pending_approval
        await page.waitForFunction(
          ([id9A1, id9A2, id9B1]: [number, number, number]) => {
            const s9A1 = document.querySelector(`[data-testid="lesson-card-${id9A1}"]`)?.getAttribute('data-lesson-status');
            const s9A2 = document.querySelector(`[data-testid="lesson-card-${id9A2}"]`)?.getAttribute('data-lesson-status');
            const s9B1 = document.querySelector(`[data-testid="lesson-card-${id9B1}"]`)?.getAttribute('data-lesson-status');
            return s9A1 === 'sent' && s9A2 === 'postponed' && s9B1 === 'pending_approval';
          },
          [lesson9ASlot1Id, lesson9ASlot2Id, lesson9BSlot1Id] as [number, number, number],
          { timeout: 30_000 },
        );

        // Check Fake Zalo Web: only 9A slot 1 was auto-sent with exact edited content & custom template
        const msgsAfterTick = fakeZalo.getMessages();
        assert.equal(msgsAfterTick.length, 1, 'Only 9A slot 1 should be auto-sent');
        assert.equal(msgsAfterTick[0].groupName, 'Lớp 9A');
        assert.equal(normalizeText(msgsAfterTick[0].text), editedPreview);
        assert.equal(fakeZalo.getMessages('Lớp 9B').length, 0);
        assert.equal(fakeZalo.getMessages('Lớp 9A Nâng Cao').length, 0);

        // 8) Manually approve 9B slot 1 on UI -> Playwright sends to "Lớp 9B"
        await page.locator(`[data-testid="approve-lesson-${lesson9BSlot1Id}"]`).click();
        await page.waitForFunction(
          (id: number) =>
            document.querySelector(`[data-testid="lesson-card-${id}"]`)?.getAttribute('data-lesson-status') === 'sent',
          lesson9BSlot1Id,
          { timeout: 30_000 },
        );

        const msgsAfterApprove = fakeZalo.getMessages();
        assert.equal(msgsAfterApprove.length, 2, 'Expected 2 messages total (9A slot 1 + 9B slot 1)');
        assert.equal(fakeZalo.getMessages('Lớp 9A').length, 1);
        assert.equal(fakeZalo.getMessages('Lớp 9B').length, 1);
        assert.equal(fakeZalo.getMessages('Lớp 9A Nâng Cao').length, 0);

        const msg9B = fakeZalo.getMessages('Lớp 9B')[0].text;
        assert.match(msg9B, /Hệ phương trình/);
        assert.match(msg9B, /Bài 3 trang 18/);
        assert.match(msg9B, /Mang máy tính cầm tay/);
        assert.doesNotMatch(msg9B, /\[TỔNG KẾT RIÊNG 9A\]/);

        // Snapshot sent_at before re-upload & restart
        const afterRes = await fetch(`${baseUrl}/api/lessons`, { headers: { Cookie: cookie1 } });
        const afterLessons = ((await afterRes.json()) as { lessons: Lesson[] }).lessons;
        lesson9ASlot1SentAt = afterLessons.find((l) => l.id === lesson9ASlot1Id)?.sent_at ?? '';
        lesson9BSlot1SentAt = afterLessons.find((l) => l.id === lesson9BSlot1Id)?.sent_at ?? '';
        assert.ok(lesson9ASlot1SentAt && lesson9BSlot1SentAt, 'Both sent lessons must have sent_at');

        // 9) Re-upload the SAME multi-sheet .xlsx via UI -> verify skippedSent = 2 & NO duplicate send
        await page.getByRole('button', { name: 'Nhập Excel', exact: true }).click();
        const initialInspect2 = page.waitForResponse(
          (res) => res.url().includes('/api/excel/inspect') && res.status() === 200,
        );
        await page.locator('[data-testid="excel-file-input"]').setInputFiles(xlsxPath);
        await initialInspect2;
        await page.locator('[data-testid="excel-mode-select"]').waitFor({ timeout: 10_000 });
        await page.locator('[data-testid="excel-mode-select"]').selectOption('multi_sheet');

        if ((await page.locator('[data-testid="excel-header-row-input"]').inputValue()) !== '2') {
          const inspectPromise2 = page.waitForResponse(
            (res) => res.url().includes('/api/excel/inspect') && res.status() === 200,
          );
          await page.locator('[data-testid="excel-header-row-input"]').fill('2');
          await inspectPromise2;
        }
        await page.locator('[data-testid="excel-map-lesson_date"] option[value="Ngày dạy"]').waitFor({
          state: 'attached',
          timeout: 10_000,
        });

        await page.locator('[data-testid="excel-map-lesson_date"]').selectOption('Ngày dạy');
        await page.locator('[data-testid="excel-map-slot_index"]').selectOption('Tiết/Ca');
        await page.locator('[data-testid="excel-map-topic"]').selectOption('Chủ đề bài học');
        await page.locator('[data-testid="excel-map-homework"]').selectOption('BTVN giao');
        await page.locator('[data-testid="excel-map-notes"]').selectOption('Ghi chú GV');
        await page.locator('[data-testid="excel-map-end_time"]').selectOption('Tan học');

        await page.locator('[data-testid="excel-upload-button"]').click();
        await page.locator('[data-testid="excel-upload-summary"]').waitFor({ timeout: 15_000 });
        assert.equal((await page.locator('[data-testid="summary-inserted"]').textContent())?.trim(), '0');
        assert.equal((await page.locator('[data-testid="summary-skipped"]').textContent())?.trim(), '2');
        assert.equal((await page.locator('[data-testid="summary-errors"]').textContent())?.trim(), '0');

        assert.equal(fakeZalo.getMessages('Lớp 9A').length, 1);
        assert.equal(fakeZalo.getMessages('Lớp 9B').length, 1);
        assert.equal(fakeZalo.getMessages('Lớp 9A Nâng Cao').length, 0);

        const recheckRes = await fetch(`${baseUrl}/api/lessons`, { headers: { Cookie: cookie1 } });
        const recheckLessons = ((await recheckRes.json()) as { lessons: Lesson[] }).lessons;
        const rc9A1 = recheckLessons.find((l) => l.id === lesson9ASlot1Id);
        const rc9B1 = recheckLessons.find((l) => l.id === lesson9BSlot1Id);
        assert.equal(rc9A1?.status, 'sent');
        assert.equal(rc9A1?.sent_at, lesson9ASlot1SentAt);
        assert.equal(rc9B1?.status, 'sent');
        assert.equal(rc9B1?.sent_at, lesson9BSlot1SentAt);
      } finally {
        await context.close();
      }
    } finally {
      await app1.close();
    }

    // --- PART 2: Restart server on SAME dataDir & zaloProfileDir ---
    const app2 = createApp({
      port: 0,
      dataDir,
      zaloProfileDir,
      zaloMode: 'fake',
      disableScheduler: true,
      silentLogs: false,
      now: nowFn,
      ...creds,
    });

    try {
      const { port } = await app2.start();
      const baseUrl = `http://127.0.0.1:${port}`;
      const cookie2 = await apiLogin(baseUrl, creds.adminUsername, creds.adminPassword);
      capturedSessionCookies.push(cookie2.split('=')[1]);

      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      attachPageMonitors(page);

      try {
        await page.goto(baseUrl, { waitUntil: 'networkidle' });
        await page.locator('#login-username').fill(creds.adminUsername);
        await page.locator('#login-password').fill(creds.adminPassword);
        await page.locator('button[type="submit"]').click();
        await page.getByRole('heading', { name: /Quản lý lớp học/i }).waitFor({ timeout: 10_000 });

        // 10a) Verify persistent states in Hàng đợi after restart
        await page.getByRole('button', { name: 'Hàng đợi', exact: true }).click();
        await page.locator(`[data-testid="lesson-card-${lesson9ASlot1Id}"]`).waitFor({ timeout: 10_000 });
        assert.equal(
          await page.locator(`[data-testid="lesson-card-${lesson9ASlot1Id}"]`).getAttribute('data-lesson-status'),
          'sent',
        );
        assert.equal(
          await page.locator(`[data-testid="lesson-card-${lesson9ASlot2Id}"]`).getAttribute('data-lesson-status'),
          'postponed',
        );
        assert.equal(
          await page.locator(`[data-testid="lesson-card-${lesson9BSlot1Id}"]`).getAttribute('data-lesson-status'),
          'sent',
        );

        // 10b) Verify send_logs in "Kết nối Zalo & Nhật ký" tab + filters
        await page.getByRole('button', { name: 'Kết nối Zalo & Nhật ký', exact: true }).click();
        await page.locator('[data-testid="zalo-logs-table"]').waitFor({ timeout: 10_000 });
        await page.waitForFunction(
          () => document.querySelectorAll('[data-testid^="send-log-row-"]').length === 2,
          undefined,
          { timeout: 10_000 },
        );

        // Verify via API that exact 2 sent logs exist
        const logsRes = await fetch(`${baseUrl}/api/zalo/logs`, { headers: { Cookie: cookie2 } });
        assert.equal(logsRes.status, 200);
        const { logs } = (await logsRes.json()) as { logs: SendLog[] };
        assert.equal(logs.length, 2);
        assert.ok(logs.every((l) => l.status === 'sent' && !l.is_test));

        // Filter by class 9A -> 1 row
        const class9AId = logs.find((l) => l.zalo_group_name === 'Lớp 9A')?.class_id;
        assert.ok(class9AId);
        await page.locator('[data-testid="log-filter-class"]').selectOption(String(class9AId));
        await page.waitForFunction(
          () => document.querySelectorAll('[data-testid^="send-log-row-"]').length === 1,
          undefined,
          { timeout: 10_000 },
        );

        // Filter by status failed -> 0 rows
        await page.locator('[data-testid="log-filter-class"]').selectOption('');
        await page.locator('[data-testid="log-filter-status"]').selectOption('failed');
        await page.waitForFunction(
          () => document.querySelectorAll('[data-testid^="send-log-row-"]').length === 0,
          undefined,
          { timeout: 10_000 },
        );
        await page.locator('[data-testid="log-filter-status"]').selectOption('');

        // 11) Responsive check across ALL 5 tabs on desktop (1280x800) & mobile (390x844)
        for (const tabLabel of NAV_TABS) {
          await page.getByRole('button', { name: tabLabel, exact: true }).click();
          await page.waitForTimeout(200);
          await checkNoHorizontalOverflow(page, { width: 1280, height: 800 }, `desktop/${tabLabel}`);
          await checkNoHorizontalOverflow(page, { width: 390, height: 844 }, `mobile/${tabLabel}`);
        }
      } finally {
        await context.close();
      }
    } finally {
      await app2.close();
    }

    // Confirm zero unexpected console errors, page errors, and HTTP 500s
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${JSON.stringify(consoleErrors)}`);
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${JSON.stringify(pageErrors)}`);
    assert.deepEqual(serverErrors, [], `Unexpected HTTP 5xx errors: ${JSON.stringify(serverErrors)}`);

    // 12) Confirm NO secrets leaked into server logs
    const joinedLogs = capturedLogs.join('\n');
    assert.ok(joinedLogs.length > 0, 'Expected server lifecycle logs to be captured');
    assert.equal(joinedLogs.includes(creds.adminPassword), false, 'Admin password leaked in logs!');
    assert.equal(joinedLogs.includes('nac_session='), false, 'Session cookie header leaked in logs!');
    for (const token of capturedSessionCookies) {
      if (token && token.length >= 12) {
        assert.equal(joinedLogs.includes(token), false, 'Session token value leaked in logs!');
      }
    }
  },
);
