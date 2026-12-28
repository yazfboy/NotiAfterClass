import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { createApp } from '../../server/src/app.js';
import type { ExcelMappingPreset, Lesson } from '../../shared/src/contracts.js';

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

async function apiLogin(baseUrl: string, username: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200);
  return extractCookiePair(res.headers.get('set-cookie'));
}

async function createClass(
  baseUrl: string,
  cookie: string,
  input: {
    name: string;
    zalo_group_name: string;
    default_end_time?: string;
    grace_minutes?: number;
    require_approval?: boolean;
  },
): Promise<{ id: number; name: string }> {
  const res = await fetch(`${baseUrl}/api/classes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      default_end_time: '19:30',
      grace_minutes: 15,
      require_approval: false,
      ...input,
    }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { class: { id: number; name: string } };
  return body.class;
}

function xlsxBlob(buf: Buffer): Blob {
  return new Blob([new Uint8Array(buf)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

async function makeWorkbookBuffer(build: (wb: ExcelJS.Workbook) => void): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  build(wb);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test('Auth protection: all Phase 2A Excel routes return 401 when unauthenticated', async (t) => {
  const dataDir = makeTempDir('nac-excel-auth-');
  const app = createApp({
    port: 0,
    dataDir,
    zaloMode: 'fake',
    disableScheduler: true,
    silentLogs: true,
    adminUsername: 'admin',
    adminPassword: 'SecretPassword!2A',
  });
  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  const dummyForm = new FormData();
  dummyForm.append('file', xlsxBlob(Buffer.from('dummy')), 'test.xlsx');

  const checks = [
    fetch(`${baseUrl}/api/excel/template`),
    fetch(`${baseUrl}/api/excel/presets`),
    fetch(`${baseUrl}/api/excel/presets/1`),
    fetch(`${baseUrl}/api/excel/presets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'P1' }),
    }),
    fetch(`${baseUrl}/api/excel/presets/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'P1' }),
    }),
    fetch(`${baseUrl}/api/excel/presets/1`, { method: 'DELETE' }),
    fetch(`${baseUrl}/api/excel/inspect`, { method: 'POST', body: dummyForm }),
    fetch(`${baseUrl}/api/excel/preview`, { method: 'POST', body: dummyForm }),
    fetch(`${baseUrl}/api/excel/upload`, { method: 'POST', body: dummyForm }),
  ];

  const responses = await Promise.all(checks);
  for (const res of responses) {
    assert.equal(res.status, 401, `Expected 401 for ${res.url}, got ${res.status}`);
  }
});

test('AC1: GET /api/excel/template downloads valid .xlsx with examples and re-uploads cleanly', async (t) => {
  const dataDir = makeTempDir('nac-excel-tpl-');
  const creds = { adminUsername: 'admin', adminPassword: 'SecretPassword!2A' };
  const app = createApp({
    port: 0,
    dataDir,
    zaloMode: 'fake',
    disableScheduler: true,
    silentLogs: true,
    now: () => new Date('2026-12-28T03:00:00.000Z'), // 10:00 VN
    ...creds,
  });
  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const cookie = await apiLogin(baseUrl, creds.adminUsername, creds.adminPassword);

  // Download before creating any class (defaults to class 9A)
  const tplRes = await fetch(`${baseUrl}/api/excel/template`, {
    headers: { Cookie: cookie },
  });
  assert.equal(tplRes.status, 200);
  assert.equal(
    tplRes.headers.get('content-type'),
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  assert.match(
    tplRes.headers.get('content-disposition') ?? '',
    /attachment; filename="mau-thong-bao-lop-hoc\.xlsx"/,
  );

  const tplBuffer = Buffer.from(await tplRes.arrayBuffer());
  assert.ok(tplBuffer.length > 500, 'Downloaded xlsx should not be empty');

  // Verify workbook structure using ExcelJS
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(tplBuffer as unknown as ArrayBuffer);
  assert.ok(wb.worksheets.length >= 2, 'Expected data sheet + guide sheet');
  assert.equal(wb.worksheets[0].name, 'Buổi học');
  assert.equal(wb.worksheets[1].name, 'Hướng dẫn');
  assert.deepEqual(
    wb.worksheets[0].getRow(1).values.slice(1),
    ['Lớp', 'Ngày học', 'Ca', 'Nội dung', 'Bài tập', 'Lời dặn', 'Giờ kết thúc'],
  );
  assert.ok(wb.worksheets[0].rowCount >= 3, 'Expected at least 2 example rows');

  // Create class 9A and upload the downloaded template straight back
  await createClass(baseUrl, cookie, { name: '9A', zalo_group_name: 'Lớp 9A' });

  // Preview first -> 2 new, 0 errors, DB remains empty
  const previewForm = new FormData();
  previewForm.append('file', xlsxBlob(tplBuffer), 'mau-thong-bao-lop-hoc.xlsx');
  const previewRes = await fetch(`${baseUrl}/api/excel/preview`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: previewForm,
  });
  assert.equal(previewRes.status, 200);
  const previewData = (await previewRes.json()) as {
    summary: { newCount: number; updateCount: number; skippedSentCount: number; errorCount: number };
    skipped_sheets: string[];
  };
  assert.deepEqual(previewData.summary, {
    total: 2,
    newCount: 2,
    updateCount: 0,
    skippedSentCount: 0,
    errorCount: 0,
  });
  assert.ok(previewData.skipped_sheets.includes('Hướng dẫn'));

  // Confirm preview did NOT write to DB
  const beforeLessonsRes = await fetch(`${baseUrl}/api/lessons`, { headers: { Cookie: cookie } });
  const beforeLessons = ((await beforeLessonsRes.json()) as { lessons: Lesson[] }).lessons;
  assert.equal(beforeLessons.length, 0);

  // Now upload the downloaded template
  const uploadForm = new FormData();
  uploadForm.append('file', xlsxBlob(tplBuffer), 'mau-thong-bao-lop-hoc.xlsx');
  const uploadRes = await fetch(`${baseUrl}/api/excel/upload`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: uploadForm,
  });
  assert.equal(uploadRes.status, 200);
  const uploadData = (await uploadRes.json()) as {
    inserted: number;
    updated: number;
    skippedSent: number;
    errors: unknown[];
    lessons: Lesson[];
  };
  assert.equal(uploadData.inserted, 2);
  assert.equal(uploadData.updated, 0);
  assert.equal(uploadData.skippedSent, 0);
  assert.equal(uploadData.errors.length, 0);
  assert.equal(uploadData.lessons.length, 2);

  // Second example row has empty homework & notes -> hidden in rendered message
  const row2 = uploadData.lessons.find((l) => l.lesson_date === '2026-12-29');
  assert.ok(row2);
  assert.doesNotMatch(row2.rendered_message, /Bài tập|Lời dặn/i);

  // Verify backward compatibility with fixtures/sample-lessons.xlsx simple upload
  const fixtureBuf = fs.readFileSync(FIXTURE_XLSX);
  const fixtureForm = new FormData();
  fixtureForm.append('file', xlsxBlob(fixtureBuf), 'sample-lessons.xlsx');
  const fixtureRes = await fetch(`${baseUrl}/api/excel/upload`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: fixtureForm,
  });
  assert.equal(fixtureRes.status, 200);
  const fixtureData = (await fixtureRes.json()) as {
    inserted: number;
    updated: number;
    skippedSent: number;
    errors: unknown[];
  };
  assert.equal(fixtureData.inserted, 0);
  assert.equal(fixtureData.updated, 2);
  assert.equal(fixtureData.skippedSent, 0);
  assert.equal(fixtureData.errors.length, 0);
});

test('AC2: single_sheet custom column mapping, preset CRUD persistence across restart, and multi_sheet import', async (t) => {
  const dataDir = makeTempDir('nac-excel-preset-');
  const creds = { adminUsername: 'admin', adminPassword: 'SecretPassword!2A' };

  let savedPresetId = 0;

  // --- Server 1: create classes, create preset, validate duplicates/updates ---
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
    const cookie = await apiLogin(baseUrl, creds.adminUsername, creds.adminPassword);

    await createClass(baseUrl, cookie, { name: '9A', zalo_group_name: 'Lớp 9A', default_end_time: '19:30' });
    await createClass(baseUrl, cookie, { name: '10B', zalo_group_name: 'Lớp 10B', default_end_time: '20:00' });

    // Create custom single_sheet preset with camelCase mapping input (verify compatibility)
    const createRes = await fetch(`${baseUrl}/api/excel/presets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: 'Mau GV Custom',
        mode: 'single_sheet',
        sheet_name: 'LichHoc',
        header_row: 2,
        column_mapping: {
          className: 'Ten Lop',
          lessonDate: 'Ngay',
          slotIndex: 'Buoi so',
          topic: 'Chu de',
          homework: 'BTVN',
          notes: 'Ghi chu GV',
          endTime: 'Ket thuc',
        },
      }),
    });
    assert.equal(createRes.status, 201);
    const created = ((await createRes.json()) as { preset: ExcelMappingPreset }).preset;
    savedPresetId = created.id;
    assert.equal(created.mode, 'single_sheet');
    assert.equal(created.sheet_name, 'LichHoc');
    assert.equal(created.header_row, 2);
    assert.equal(created.column_mapping.class_name, 'Ten Lop');
    assert.equal(created.column_mapping.lesson_date, 'Ngay');

    // Duplicate name (case-insensitive) -> 409
    const dupRes = await fetch(`${baseUrl}/api/excel/presets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: 'mau gv custom',
        mode: 'multi_sheet',
        column_mapping: { lesson_date: 'Ngay', topic: 'Bai hoc' },
      }),
    });
    assert.equal(dupRes.status, 409);

    // Invalid preset validation -> 400
    const badRes = await fetch(`${baseUrl}/api/excel/presets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: '   ',
        mode: 'single_sheet',
        column_mapping: { lesson_date: 'Ngay', topic: 'Bai hoc' },
      }),
    });
    assert.equal(badRes.status, 400);

    // Empty single_sheet missing class_name -> 400
    const missingClassMapRes = await fetch(`${baseUrl}/api/excel/presets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: 'Thieu Cot Lop',
        mode: 'single_sheet',
        column_mapping: { lesson_date: 'Ngay', topic: 'Bai hoc' },
      }),
    });
    assert.equal(missingClassMapRes.status, 400);
  } finally {
    await app1.close();
  }

  // --- Server 2: restart on same dataDir -> preset persists and drives inspect/upload ---
  const app2 = createApp({
    port: 0,
    dataDir,
    zaloMode: 'fake',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });
  t.after(async () => {
    await app2.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app2.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const cookie = await apiLogin(baseUrl, creds.adminUsername, creds.adminPassword);

  const listRes = await fetch(`${baseUrl}/api/excel/presets`, { headers: { Cookie: cookie } });
  assert.equal(listRes.status, 200);
  const { presets } = (await listRes.json()) as { presets: ExcelMappingPreset[] };
  assert.equal(presets.length, 1);
  assert.equal(presets[0].id, savedPresetId);

  // Build single_sheet file matching the custom preset (header on row 2, weird column names)
  const customSingleBuf = await makeWorkbookBuffer((wb) => {
    const ws = wb.addWorksheet('LichHoc');
    ws.addRow(['LICH GIANG DAY TUAN 1']); // Row 1 title
    ws.addRow(['Ten Lop', 'Ngay', 'Buoi so', 'Chu de', 'BTVN', 'Ghi chu GV', 'Ket thuc']); // Row 2 headers
    ws.addRow(['9A', '28/12/2026', 1, 'Hàm số bậc nhất', 'Bài 1-3', 'Nhớ nộp vở', '19:45']);
    ws.addRow(['10B', '28/12/2026', 2, 'Mệnh đề logic', '', '', '']);
  });

  // Inspect detects header row 2
  const inspectForm = new FormData();
  inspectForm.append('file', xlsxBlob(customSingleBuf), 'custom.xlsx');
  const inspectRes = await fetch(`${baseUrl}/api/excel/inspect`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: inspectForm,
  });
  assert.equal(inspectRes.status, 200);
  const inspected = (await inspectRes.json()) as {
    active_sheet: string;
    header_row: number;
    headers: string[];
    sample_rows: Array<Record<string, string>>;
  };
  assert.equal(inspected.active_sheet, 'LichHoc');
  assert.equal(inspected.headers.length, 7);
  assert.equal(inspected.header_row, 2);

  // Upload using only presetId!
  const upCustomForm = new FormData();
  upCustomForm.append('file', xlsxBlob(customSingleBuf), 'custom.xlsx');
  upCustomForm.append('presetId', String(savedPresetId));
  const upCustomRes = await fetch(`${baseUrl}/api/excel/upload`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: upCustomForm,
  });
  assert.equal(upCustomRes.status, 200);
  const upCustomData = (await upCustomRes.json()) as {
    inserted: number;
    errors: unknown[];
    lessons: Lesson[];
  };
  assert.equal(upCustomData.inserted, 2);
  assert.equal(upCustomData.errors.length, 0);
  const l9a = upCustomData.lessons.find((l) => l.class_name === '9A');
  const l10b = upCustomData.lessons.find((l) => l.class_name === '10B');
  assert.ok(l9a && l10b);
  assert.equal(l9a.lesson_date, '2026-12-28');
  assert.equal(l9a.end_time, '19:45');
  assert.equal(l10b.slot_index, 2);
  assert.equal(l10b.end_time, '20:00'); // fell back to class default_end_time

  // Create multi_sheet preset, update it, and upload multi_sheet file (sheet name = class name)
  const msCreateRes = await fetch(`${baseUrl}/api/excel/presets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      name: 'Nhieu sheet co ban',
      mode: 'multi_sheet',
      header_row: 1,
      column_mapping: {
        lesson_date: 'DateCol',
        topic: 'TopicCol',
        homework: 'HWCol',
      },
    }),
  });
  assert.equal(msCreateRes.status, 201);
  const msPreset = ((await msCreateRes.json()) as { preset: ExcelMappingPreset }).preset;

  const msUpdateRes = await fetch(`${baseUrl}/api/excel/presets/${msPreset.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      is_default: true,
      column_mapping: {
        lesson_date: 'DateCol',
        topic: 'TopicCol',
        homework: 'HWCol',
        notes: 'NoteCol',
      },
    }),
  });
  assert.equal(msUpdateRes.status, 200);
  const updatedMsPreset = ((await msUpdateRes.json()) as { preset: ExcelMappingPreset }).preset;
  assert.equal(updatedMsPreset.is_default, true);
  assert.equal(updatedMsPreset.column_mapping.notes, 'NoteCol');

  const multiBuf = await makeWorkbookBuffer((wb) => {
    const s9a = wb.addWorksheet('9A');
    s9a.addRow(['DateCol', 'TopicCol', 'HWCol', 'NoteCol']);
    s9a.addRow(['2026-12-30', 'Hình học không gian', 'Bài 5', 'Mang compa']);

    const s10b = wb.addWorksheet('10B');
    s10b.addRow(['DateCol', 'TopicCol', 'HWCol', 'NoteCol']);
    s10b.addRow(['2026-12-30', 'Vectơ tổng', 'Bài 8', '']);

    const guide = wb.addWorksheet('Hướng dẫn');
    guide.addRow(['Không nên đọc sheet này']);
  });

  const msUpForm = new FormData();
  msUpForm.append('file', xlsxBlob(multiBuf), 'multi.xlsx');
  msUpForm.append('presetId', String(msPreset.id));
  const msUpRes = await fetch(`${baseUrl}/api/excel/upload`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: msUpForm,
  });
  assert.equal(msUpRes.status, 200);
  const msUpData = (await msUpRes.json()) as {
    inserted: number;
    processed_sheets: string[];
    skipped_sheets: string[];
    errors: unknown[];
  };
  assert.equal(msUpData.inserted, 2);
  assert.equal(msUpData.errors.length, 0);
  assert.deepEqual(msUpData.processed_sheets, ['9A', '10B']);
  assert.deepEqual(msUpData.skipped_sheets, ['Hướng dẫn']);

  // Delete preset works cleanly
  const delRes = await fetch(`${baseUrl}/api/excel/presets/${msPreset.id}`, {
    method: 'DELETE',
    headers: { Cookie: cookie },
  });
  assert.equal(delRes.status, 200);
  const afterDelRes = await fetch(`${baseUrl}/api/excel/presets/${msPreset.id}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(afterDelRes.status, 404);
});

test('AC3 & AC4: preview classifies new/update/skippedSent/errors per row & sheet without DB writes, and upsert never touches sent/sending lessons', async (t) => {
  const dataDir = makeTempDir('nac-excel-upsert-');
  const creds = { adminUsername: 'admin', adminPassword: 'SecretPassword!2A' };
  const app = createApp({
    port: 0,
    dataDir,
    zaloMode: 'fake',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });
  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const cookie = await apiLogin(baseUrl, creds.adminUsername, creds.adminPassword);

  const cls9A = await createClass(baseUrl, cookie, {
    name: '9A',
    zalo_group_name: 'Lớp 9A',
    require_approval: false,
  });
  const cls9B = await createClass(baseUrl, cookie, {
    name: '9B',
    zalo_group_name: 'Lớp 9B',
    require_approval: true,
  });

  // Seed initial lessons via Excel upload: 1 scheduled, 1 marked sent, 1 marked sending
  const initialBuf = await makeWorkbookBuffer((wb) => {
    const s = wb.addWorksheet('Data');
    s.addRow(['Lớp', 'Ngày học', 'Ca', 'Nội dung', 'Bài tập', 'Lời dặn', 'Giờ kết thúc']);
    s.addRow(['9A', '2026-12-28', 1, 'Bài cũ scheduled', 'BT cũ', '', '19:30']);
    s.addRow(['9A', '2026-12-29', 1, 'Bài đã sent gốc', 'BT gốc', 'Lời dặn gốc', '19:30']);
    s.addRow(['9A', '2026-12-30', 1, 'Bài đang sending gốc', '', '', '19:30']);
  });
  const initForm = new FormData();
  initForm.append('file', xlsxBlob(initialBuf), 'init.xlsx');
  const initRes = await fetch(`${baseUrl}/api/excel/upload`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: initForm,
  });
  assert.equal(initRes.status, 200);

  const originalSentAt = '2026-12-29T12:46:00.000Z';
  app.db
    .prepare(`UPDATE lessons SET status = 'sent', sent_at = ? WHERE class_id = ? AND lesson_date = '2026-12-29'`)
    .run(originalSentAt, cls9A.id);
  app.db
    .prepare(`UPDATE lessons SET status = 'sending' WHERE class_id = ? AND lesson_date = '2026-12-30'`)
    .run(cls9A.id);

  // Build multi_sheet workbook containing:
  // - 9A: 1 update (28/12), 1 skippedSent (29/12 sent), 1 skippedSent (30/12 sending), 1 new (31/12), 1 bad date, 1 duplicate row
  // - 9B: 1 new (require_approval -> pending_approval), 1 empty topic error
  // - LopKhongTonTai: sheet-level error
  const mixedBuf = await makeWorkbookBuffer((wb) => {
    const s9a = wb.addWorksheet('9A');
    s9a.addRow(['Ngày học', 'Ca', 'Nội dung', 'Bài tập', 'Lời dặn', 'Giờ kết thúc']);
    s9a.addRow(['2026-12-28', 1, 'Bài MỚI cập nhật', 'BT mới', 'Dặn mới', '19:45']); // update
    s9a.addRow(['2026-12-29', 1, 'Cố tình ghi đè SENT', 'Ghi đè', '', '20:00']); // skippedSent
    s9a.addRow(['2026-12-30', 1, 'Cố tình ghi đè SENDING', '', '', '20:00']); // skippedSent
    s9a.addRow(['2026-12-31', 1, 'Bài mới 9A', 'BT 31', '', '19:30']); // new
    s9a.addRow(['31/02/2026', 1, 'Ngày không tồn tại', '', '', '']); // error row 6
    s9a.addRow(['2026-12-31', 1, 'Dòng trùng trong cùng file', '', '', '']); // error row 7

    const s9b = wb.addWorksheet('9B');
    s9b.addRow(['Ngày học', 'Ca', 'Nội dung']);
    s9b.addRow(['2026-12-31', 1, 'Bài mới lớp chờ duyệt']); // new (pending_approval)
    s9b.addRow(['2026-12-28', 1, '']); // error row 3 empty topic

    const sBad = wb.addWorksheet('LopKhongTonTai');
    sBad.addRow(['Ngày học', 'Nội dung']);
    sBad.addRow(['2026-12-31', 'Không hợp lệ']); // sheet-level error
  });

  // Preview must report exact counts and errors per sheet/row WITHOUT writing DB
  const previewForm = new FormData();
  previewForm.append('file', xlsxBlob(mixedBuf), 'mixed.xlsx');
  previewForm.append('mode', 'multi_sheet');
  const previewRes = await fetch(`${baseUrl}/api/excel/preview`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: previewForm,
  });
  assert.equal(previewRes.status, 200);
  const previewData = (await previewRes.json()) as {
    summary: { total: number; newCount: number; updateCount: number; skippedSentCount: number; errorCount: number };
    items: Array<{ action: string; class_name: string; lesson_date: string; next_status: string }>;
    errors: Array<{ sheet: string; row: number; message: string }>;
  };

  assert.deepEqual(previewData.summary, {
    total: 9,
    newCount: 2,
    updateCount: 1,
    skippedSentCount: 2,
    errorCount: 4,
  });

  const p9b = previewData.items.find((i) => i.class_name === '9B');
  assert.ok(p9b);
  assert.equal(p9b.next_status, 'pending_approval');

  assert.ok(previewData.errors.some((e) => e.sheet === '9A' && e.row === 6));
  assert.ok(previewData.errors.some((e) => e.sheet === '9A' && e.row === 7));
  assert.ok(previewData.errors.some((e) => e.sheet === '9B' && e.row === 3));
  assert.ok(previewData.errors.some((e) => e.sheet === 'LopKhongTonTai'));

  // Verify DB was NOT modified by preview
  const dbCountBefore = (app.db.prepare('SELECT COUNT(*) AS cnt FROM lessons').get() as { cnt: number }).cnt;
  assert.equal(dbCountBefore, 3);
  const scheduledBefore = app.db
    .prepare(`SELECT topic FROM lessons WHERE class_id = ? AND lesson_date = '2026-12-28'`)
    .get(cls9A.id) as { topic: string };
  assert.equal(scheduledBefore.topic, 'Bài cũ scheduled');

  // Now actually upload
  const uploadForm = new FormData();
  uploadForm.append('file', xlsxBlob(mixedBuf), 'mixed.xlsx');
  uploadForm.append('mode', 'multi_sheet');
  const uploadRes = await fetch(`${baseUrl}/api/excel/upload`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: uploadForm,
  });
  assert.equal(uploadRes.status, 200);
  const uploadData = (await uploadRes.json()) as {
    inserted: number;
    updated: number;
    skippedSent: number;
    errors: Array<{ sheet: string; row: number; message: string }>;
  };
  assert.equal(uploadData.inserted, 2);
  assert.equal(uploadData.updated, 1);
  assert.equal(uploadData.skippedSent, 2);
  assert.equal(uploadData.errors.length, 4);

  // Verify scheduled row updated properly
  const scheduledAfter = app.db
    .prepare(`SELECT topic, homework, notes, end_time, status FROM lessons WHERE class_id = ? AND lesson_date = '2026-12-28'`)
    .get(cls9A.id) as { topic: string; homework: string; notes: string; end_time: string; status: string };
  assert.equal(scheduledAfter.topic, 'Bài MỚI cập nhật');
  assert.equal(scheduledAfter.homework, 'BT mới');
  assert.equal(scheduledAfter.notes, 'Dặn mới');
  assert.equal(scheduledAfter.end_time, '19:45');
  assert.equal(scheduledAfter.status, 'scheduled');

  // Verify SENT row is 100% untouched
  const sentAfter = app.db
    .prepare(`SELECT topic, homework, notes, end_time, status, sent_at FROM lessons WHERE class_id = ? AND lesson_date = '2026-12-29'`)
    .get(cls9A.id) as { topic: string; homework: string; notes: string; end_time: string; status: string; sent_at: string };
  assert.equal(sentAfter.topic, 'Bài đã sent gốc');
  assert.equal(sentAfter.homework, 'BT gốc');
  assert.equal(sentAfter.notes, 'Lời dặn gốc');
  assert.equal(sentAfter.end_time, '19:30');
  assert.equal(sentAfter.status, 'sent');
  assert.equal(sentAfter.sent_at, originalSentAt);

  // Verify SENDING row is 100% untouched
  const sendingAfter = app.db
    .prepare(`SELECT topic, end_time, status FROM lessons WHERE class_id = ? AND lesson_date = '2026-12-30'`)
    .get(cls9A.id) as { topic: string; end_time: string; status: string };
  assert.equal(sendingAfter.topic, 'Bài đang sending gốc');
  assert.equal(sendingAfter.end_time, '19:30');
  assert.equal(sendingAfter.status, 'sending');

  // Verify class 9B new lesson got pending_approval
  const cls9BLesson = app.db
    .prepare(`SELECT status, topic FROM lessons WHERE class_id = ? AND lesson_date = '2026-12-31'`)
    .get(cls9B.id) as { status: string; topic: string };
  assert.equal(cls9BLesson.status, 'pending_approval');
  assert.equal(cls9BLesson.topic, 'Bài mới lớp chờ duyệt');
});
