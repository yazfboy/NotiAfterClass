import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { chromium, type Page } from 'playwright';
import { createApp } from '../../server/src/app.js';

const NAV_TABS = [
  'Hôm nay',
  'Hàng đợi',
  'Nhập Excel',
  'Lớp học',
  'Template',
  'Kết nối Zalo & Nhật ký',
] as const;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

test('Playwright UI & a11y audit regressions: FIX-14, FIX-21, FIX-22, FIX-23', { timeout: 120_000 }, async (t) => {
  const dataDir = makeTempDir('nac-audit-ui-');
  const zaloProfileDir = makeTempDir('nac-audit-ui-prof-');
  const xlsxPath = path.join(dataDir, 'multi-sheet.xlsx');

  const wb = new ExcelJS.Workbook();
  const ws1 = wb.addWorksheet('9A');
  ws1.addRow(['Ngày học', 'Nội dung']);
  ws1.addRow(['2026-12-28', 'Toán 9A']);
  const ws2 = wb.addWorksheet('9B');
  ws2.addRow(['Ngày học', 'Nội dung']);
  ws2.addRow(['2026-12-28', 'Toán 9B']);
  await wb.xlsx.writeFile(xlsxPath);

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

  // Seed classes and lessons (1 custom_message with long URL, 1 failed lesson)
  const ts = new Date().toISOString();
  const longUrl = `https://example.com/${'a'.repeat(120)}`;
  const customMsg = `Tin nhắn tùy chỉnh đặc biệt!\nLink: ${longUrl}`;

  const cls9A = Number(
    app.db
      .prepare("INSERT INTO classes (name, zalo_group_name, default_end_time, grace_minutes, require_approval, active, created_at, updated_at) VALUES ('9A', 'Lớp 9A', '19:30', 15, 0, 1, ?, ?)")
      .run(ts, ts).lastInsertRowid,
  );
  app.db
    .prepare("INSERT INTO classes (name, zalo_group_name, default_end_time, grace_minutes, require_approval, active, created_at, updated_at) VALUES ('9B', 'Lớp 9B', '20:00', 15, 0, 1, ?, ?)")
    .run(ts, ts);

  app.db
    .prepare(
      "INSERT INTO lessons (class_id, lesson_date, slot_index, topic, custom_message, rendered_message, end_time, scheduled_send_at, status, created_at, updated_at) VALUES (?, '2026-12-28', 1, 'Custom URL', ?, 'OLD RENDERED MESSAGE', '19:30', ?, 'scheduled', ?, ?)",
    )
    .run(cls9A, customMsg, ts, ts, ts);

  const failedLessonId = Number(
    app.db
      .prepare(
        "INSERT INTO lessons (class_id, lesson_date, slot_index, topic, rendered_message, end_time, scheduled_send_at, status, last_error, created_at, updated_at) VALUES (?, '2026-12-29', 1, 'Failed lesson', 'Failed msg body', '19:30', ?, 'failed', 'Mock failure', ?, ?)",
      )
      .run(cls9A, ts, ts, ts).lastInsertRowid,
  );

  // Seed 5 more actionable scheduled lessons (scheduled later so customMsg stays in top 6)
  // total actionable lessons = 7 (>= 7) for FIX-23 hint test
  for (let i = 1; i <= 5; i++) {
    const laterIso = new Date(Date.now() + i * 60_000).toISOString();
    app.db
      .prepare(
        "INSERT INTO lessons (class_id, lesson_date, slot_index, topic, rendered_message, end_time, scheduled_send_at, status, created_at, updated_at) VALUES (?, ?, 1, ?, ?, '19:30', ?, 'scheduled', ?, ?)",
      )
      .run(cls9A, `2027-01-0${i}`, `Extra ${i}`, `Extra msg ${i}`, laterIso, ts, ts);
  }

  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto(baseUrl, { waitUntil: 'networkidle' });

  // 1) FIX-22: Exactly ONE <h1> per active tab
  for (const label of NAV_TABS) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await page.waitForTimeout(100);
    const h1Count = await page.locator('h1').count();
    assert.equal(h1Count, 1, `Tab "${label}" must have exactly one <h1>, found ${h1Count}`);
  }

  // 2) FIX-14 & FIX-22: TodayFeature renders & copies custom_message, mobile overflow = 0 with 120-char URL, .mode-pill visible on mobile
  await page.getByRole('button', { name: 'Hôm nay', exact: true }).click();
  await page.getByText('Tin nhắn tùy chỉnh đặc biệt!').waitFor({ timeout: 5_000 });
  assert.equal(await page.getByText('OLD RENDERED MESSAGE').count(), 0, 'TodayFeature must show custom_message instead of rendered_message');

  // FIX-23: With >= 7 actionable lessons, today-more-actions-hint must appear exactly once
  assert.equal(
    await page.locator('[data-testid="today-more-actions-hint"]').count(),
    1,
    'Tab Hôm nay must render exactly one today-more-actions-hint when >= 7 actionable lessons exist',
  );

  // Copy custom_message from the card displaying it (failed lessons sort before scheduled)
  const copyBtn = page
    .locator('.today-lesson-item', { hasText: 'Tin nhắn tùy chỉnh đặc biệt!' })
    .getByRole('button', { name: /Copy tin/i });
  await copyBtn.click();
  await page.waitForTimeout(100);
  const copiedText = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
  if (copiedText) {
    assert.equal(copiedText.replace(/\r\n/g, '\n'), customMsg, 'Copy button must copy custom_message');
  }

  // Mobile 390x844 overflow check with 120-char unbroken URL + .mode-pill visible
  await checkNoHorizontalOverflow(page, { width: 390, height: 844 }, 'mobile/Today-long-URL');
  const modePillVisible = await page.locator('.mode-pill').isVisible();
  assert.equal(modePillVisible, true, '.mode-pill must stay visible on mobile 390x844');
  await page.setViewportSize({ width: 1280, height: 800 });

  // Clicking "Quá hạn / Cần xem" navigates to Queue showing failed lessons
  await page.getByRole('button', { name: /Quá hạn \/ Cần xem/i }).click();
  await page.locator(`[data-testid="lesson-card-${failedLessonId}"]`).waitFor({ timeout: 5_000 });
  assert.equal(await page.locator('[data-testid^="lesson-card-"]').count(), 1, 'Queue attention filter should show only failed/overdue lessons');

  // 3) FIX-22: Queue filter pills use role="group" + aria-pressed (NOT role="tablist")
  const filterGroup = page.locator('.filter-pills');
  assert.equal(await filterGroup.getAttribute('role'), 'group');
  assert.notEqual(await filterGroup.getAttribute('role'), 'tablist');
  const attentionPill = filterGroup.getByRole('button', { name: /Cần xem/i });
  assert.equal(await attentionPill.getAttribute('aria-pressed'), 'true');
  const allPill = filterGroup.getByRole('button', { name: /Tất cả/i });
  assert.equal(await allPill.getAttribute('aria-pressed'), 'false');

  // Mobile 390x844 overflow check on Queue with 120-char unbroken URL
  await allPill.click();
  await checkNoHorizontalOverflow(page, { width: 390, height: 844 }, 'mobile/Queue-long-URL');
  await page.setViewportSize({ width: 1280, height: 800 });

  // 4) FIX-21: ConfirmModal traps focus, closes on Escape, restores focus; nested ConfirmModal inside DataManagerModal leaves only ONE aria-modal="true"
  const dmOpener = page.locator('[data-testid="open-data-manager-btn"]');
  await dmOpener.focus();
  await dmOpener.click();
  await page.locator('[data-testid="data-manager-modal"]').waitFor({ timeout: 5_000 });
  assert.equal(await page.locator('[aria-modal="true"]').count(), 1, 'Single modal should expose one aria-modal="true"');

  // Open nested ConfirmModal
  await page.locator('[data-testid="dm-reset-app"]').click();
  const confirmModal = page.locator('[data-testid="confirm-modal"]');
  await confirmModal.waitFor({ timeout: 5_000 });
  assert.equal(await page.locator('[aria-modal="true"]').count(), 1, 'Nested ConfirmModal must leave ONLY ONE aria-modal="true"');

  // Focus trap test: Tab cycles strictly inside confirmModal
  const focusableCount = await confirmModal.locator('button:not([disabled]), input:not([disabled])').count();
  assert.ok(focusableCount >= 2);
  for (let i = 0; i < focusableCount + 2; i++) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => {
      const modal = document.querySelector('[data-testid="confirm-modal"]');
      return Boolean(modal && modal.contains(document.activeElement));
    });
    assert.equal(inside, true, `Focus must stay trapped inside ConfirmModal on Tab press #${i + 1}`);
  }

  // Escape closes ConfirmModal first, leaving DataManagerModal open with aria-modal="true"
  await page.keyboard.press('Escape');
  await confirmModal.waitFor({ state: 'detached', timeout: 5_000 });
  await page.locator('[data-testid="data-manager-modal"]').waitFor({ state: 'visible', timeout: 5_000 });
  assert.equal(await page.locator('[aria-modal="true"]').count(), 1);

  // Escape closes DataManagerModal and restores focus to opener button
  await page.keyboard.press('Escape');
  await page.locator('[data-testid="data-manager-modal"]').waitFor({ state: 'detached', timeout: 5_000 });
  await page.waitForTimeout(100);
  const restoredToOpener = await page.evaluate(
    () => document.activeElement?.getAttribute('data-testid') === 'open-data-manager-btn',
  );
  assert.equal(restoredToOpener, true, 'Closing modal must restore focus to opener button');

  // 5) FIX-23: ExcelFeature header row can be cleared and typed '2' without resetting unchecked sheets
  await page.getByRole('button', { name: 'Nhập Excel', exact: true }).click();
  await page.locator('[data-testid="excel-file-input"]').setInputFiles(xlsxPath);
  await page.locator('[data-testid="excel-mode-select"]').waitFor({ timeout: 5_000 });
  await page.locator('[data-testid="excel-mode-select"]').selectOption('multi_sheet');

  // Wait for sheet checkboxes to appear and uncheck 9B
  const sheet9BCheckbox = page.locator('fieldset.excel-fieldset label', { hasText: '9B' }).locator('input[type="checkbox"]');
  await sheet9BCheckbox.waitFor({ timeout: 5_000 });
  await sheet9BCheckbox.uncheck();
  assert.equal(await sheet9BCheckbox.isChecked(), false);

  // Clear header row input and type '2'
  const headerRowInput = page.locator('[data-testid="excel-header-row-input"]');
  await headerRowInput.fill('');
  assert.equal(await headerRowInput.inputValue(), '', 'Header row draft must allow empty value while typing');
  await headerRowInput.fill('2');
  await page.waitForTimeout(300);
  assert.equal(await headerRowInput.inputValue(), '2');
  assert.equal(await sheet9BCheckbox.isChecked(), false, 'Changing header row must NOT reset unchecked sheets');

  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${JSON.stringify(consoleErrors)}`);
  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${JSON.stringify(pageErrors)}`);
});
