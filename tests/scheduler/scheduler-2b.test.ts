import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../../server/src/app.js';
import { renderLessonMessage } from '../../server/src/modules/templates/index.js';
import { addMinutes, vietnamLocalToDate } from '../../server/src/core/time.js';
import type {
  Lesson,
  MessageTemplate,
  ZaloSendInput,
  ZaloSendResult,
  ZaloSender,
} from '../../shared/src/contracts.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function extractCookie(setCookie: string | null): string {
  assert.ok(setCookie, 'Expected Set-Cookie header');
  const pair = setCookie.split(';')[0]?.trim();
  assert.ok(pair && pair.includes('='), 'Expected valid cookie pair');
  return pair;
}

async function login(baseUrl: string, username: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200);
  return extractCookie(res.headers.get('set-cookie'));
}

function createMockZaloSender(options?: {
  delayMs?: number;
  now?: () => Date;
  failNext?: { error_code: ZaloSendResult['error_code']; error_message: string };
}) {
  const sent: ZaloSendInput[] = [];
  let failConfig = options?.failNext ?? null;

  const sender: ZaloSender = {
    async sendMessage(input: ZaloSendInput): Promise<ZaloSendResult> {
      if (options?.delayMs) {
        await new Promise((r) => setTimeout(r, options.delayMs));
      }
      if (failConfig) {
        const err = failConfig;
        failConfig = null;
        return {
          ok: false,
          mode: 'fake',
          dry_run: false,
          error_code: err.error_code,
          error_message: err.error_message,
        };
      }
      sent.push({ ...input });
      return {
        ok: true,
        mode: 'fake',
        dry_run: false,
        matched_group: input.groupName,
        sent_at: (options?.now ?? (() => new Date()))().toISOString(),
      };
    },
    async getSessionStatus() {
      return {
        mode: 'fake',
        state: 'connected',
        message: 'Mock connected',
        updated_at: (options?.now ?? (() => new Date()))().toISOString(),
      };
    },
    async getQrCode() {
      return {
        state: 'connected',
        qr_data_url: null,
        message: 'Mock connected',
        updated_at: (options?.now ?? (() => new Date()))().toISOString(),
      };
    },
    async testSend(input) {
      return this.sendMessage(input);
    },
  };

  return {
    sender,
    sent,
    setFailNext(error_code: ZaloSendResult['error_code'], error_message: string) {
      failConfig = { error_code, error_message };
    },
  };
}

function insertLessonDirect(
  db: ReturnType<typeof createApp>['db'],
  input: {
    classId: number;
    lessonDate: string;
    slotIndex?: number;
    topic: string;
    homework?: string;
    notes?: string;
    endTime?: string;
    graceMinutes?: number;
    status?: string;
    customMessage?: string | null;
    nowIso: string;
  },
): number {
  const endTime = input.endTime ?? '19:30';
  const grace = input.graceMinutes ?? 15;
  const scheduledSendAt = addMinutes(vietnamLocalToDate(input.lessonDate, endTime), grace).toISOString();
  const res = db
    .prepare(
      `INSERT INTO lessons (
         class_id, lesson_date, slot_index, topic, homework, notes,
         end_time, scheduled_send_at, custom_message, rendered_message,
         status, attempts, last_error, sent_at, source_sheet, source_row,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, 'test', 2, ?, ?)`,
    )
    .run(
      input.classId,
      input.lessonDate,
      input.slotIndex ?? 1,
      input.topic,
      input.homework ?? '',
      input.notes ?? '',
      endTime,
      scheduledSendAt,
      input.customMessage ?? null,
      `Initial: ${input.topic}`,
      input.status ?? 'scheduled',
      input.nowIso,
      input.nowIso,
    );
  return Number(res.lastInsertRowid);
}

test('Phase 2B: Auth 401 protects all scheduler, lessons, and templates endpoints', async (t) => {
  const dataDir = makeTempDir('nac-2b-auth-');
  const mock = createMockZaloSender();
  const app = createApp({
    port: 0,
    dataDir,
    disableScheduler: true,
    silentLogs: true,
    zaloSender: mock.sender,
    adminUsername: 'admin',
    adminPassword: 'StrongPassword!2B',
  });

  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  const endpoints: Array<[string, string]> = [
    ['GET', '/api/scheduler/status'],
    ['POST', '/api/scheduler/tick'],
    ['GET', '/api/lessons'],
    ['PATCH', '/api/lessons/1'],
    ['POST', '/api/lessons/1/postpone'],
    ['POST', '/api/lessons/1/resume'],
    ['POST', '/api/lessons/1/cancel'],
    ['POST', '/api/lessons/1/approve'],
    ['POST', '/api/lessons/1/retry'],
    ['POST', '/api/lessons/1/send'],
    ['GET', '/api/templates'],
    ['POST', '/api/templates'],
    ['POST', '/api/templates/preview'],
    ['PUT', '/api/templates/1'],
    ['DELETE', '/api/templates/1'],
  ];

  for (const [method, url] of endpoints) {
    const res = await fetch(`${baseUrl}${url}`, {
      method,
      headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
      ...(method === 'GET' ? {} : { body: JSON.stringify({}) }),
    });
    assert.equal(res.status, 401, `${method} ${url} must require auth (401)`);
  }
});

test('Phase 2B AC1 & AC2: Scheduler VN timezone auto-send, require_approval, single-flight lock, and overdue threshold', async (t) => {
  const dataDir = makeTempDir('nac-2b-sched-');
  let currentNow = new Date('2026-12-28T19:44:59+07:00');
  const mock = createMockZaloSender({ delayMs: 120, now: () => currentNow });

  const app = createApp({
    port: 0,
    dataDir,
    disableScheduler: true,
    silentLogs: true,
    overdueThresholdMinutes: 120,
    zaloSender: mock.sender,
    now: () => currentNow,
    adminUsername: 'admin',
    adminPassword: 'StrongPassword!2B',
  });

  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const cookie = await login(baseUrl, 'admin', 'StrongPassword!2B');

  // Create Auto class (9A) and Require-Approval class (9B)
  const createCls = async (name: string, group: string, requireApproval: boolean) => {
    const r = await fetch(`${baseUrl}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name,
        zalo_group_name: group,
        default_end_time: '19:30',
        grace_minutes: 15,
        require_approval: requireApproval,
      }),
    });
    assert.equal(r.status, 201);
    return ((await r.json()) as { class: { id: number } }).class.id;
  };

  const classAutoId = await createCls('9A', 'Nhóm Lớp 9A', false);
  const classApprovalId = await createCls('9B', 'Nhóm Lớp 9B', true);

  // Due at 2026-12-28 19:45+07:00
  const autoLessonId = insertLessonDirect(app.db, {
    classId: classAutoId,
    lessonDate: '2026-12-28',
    topic: 'Phương trình bậc hai',
    homework: 'Bài 1–5',
    nowIso: currentNow.toISOString(),
  });
  const approvalLessonId = insertLessonDirect(app.db, {
    classId: classApprovalId,
    lessonDate: '2026-12-28',
    topic: 'Hình học đường tròn',
    nowIso: currentNow.toISOString(),
  });

  // Already overdue: scheduled at 2026-12-28 17:15+07:00 (17:00 + 15m) -> at 19:45+07:00 it is 150m late (>120m)
  const overdueLessonId = insertLessonDirect(app.db, {
    classId: classAutoId,
    lessonDate: '2026-12-28',
    slotIndex: 2,
    topic: 'Buổi học quá hạn',
    endTime: '17:00',
    nowIso: currentNow.toISOString(),
  });

  // Postponed & Cancelled lessons that are due NOW -> must NEVER be auto-sent
  const postponedLessonId = insertLessonDirect(app.db, {
    classId: classAutoId,
    lessonDate: '2026-12-28',
    slotIndex: 3,
    topic: 'Buổi đã hoãn',
    status: 'postponed',
    nowIso: currentNow.toISOString(),
  });
  const cancelledLessonId = insertLessonDirect(app.db, {
    classId: classAutoId,
    lessonDate: '2026-12-28',
    slotIndex: 4,
    topic: 'Buổi đã hủy',
    status: 'cancelled',
    nowIso: currentNow.toISOString(),
  });

  // 1) Before due (19:44:59+07:00): only overdue lesson turns overdue; 19:45 lessons wait
  const earlyTickRes = await fetch(`${baseUrl}/api/scheduler/tick`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(earlyTickRes.status, 200);
  const earlyTick = (await earlyTickRes.json()) as {
    sent: number;
    pending_approval: number;
    overdue: number;
  };
  assert.equal(earlyTick.sent, 0);
  assert.equal(earlyTick.pending_approval, 0);
  assert.equal(earlyTick.overdue, 1);
  assert.equal(mock.sent.length, 0);

  const getLesson = async (id: number) => {
    const r = await fetch(`${baseUrl}/api/lessons/${id}`, { headers: { Cookie: cookie } });
    assert.equal(r.status, 200);
    return ((await r.json()) as { lesson: Lesson }).lesson;
  };

  assert.equal((await getLesson(autoLessonId)).status, 'scheduled');
  assert.equal((await getLesson(approvalLessonId)).status, 'scheduled');
  assert.equal((await getLesson(overdueLessonId)).status, 'overdue');

  // 2) Exactly at due time (19:45:00+07:00): fire 2 concurrent ticks (single-flight lock!)
  currentNow = new Date('2026-12-28T19:45:00+07:00');
  const [tickRes1, tickRes2] = await Promise.all([
    fetch(`${baseUrl}/api/scheduler/tick`, { method: 'POST', headers: { Cookie: cookie } }),
    fetch(`${baseUrl}/api/scheduler/tick`, { method: 'POST', headers: { Cookie: cookie } }),
  ]);
  assert.equal(tickRes1.status, 200);
  assert.equal(tickRes2.status, 200);
  const t1 = (await tickRes1.json()) as { skipped: boolean; sent: number; pending_approval: number };
  const t2 = (await tickRes2.json()) as { skipped: boolean; sent: number; pending_approval: number };

  // One executed, one skipped due to single-flight lock
  assert.equal([t1.skipped, t2.skipped].filter(Boolean).length, 1);
  const executed = t1.skipped ? t2 : t1;
  assert.equal(executed.sent, 1);
  assert.equal(executed.pending_approval, 1);

  assert.equal(mock.sent.length, 1, 'Single-flight must guarantee EXACTLY 1 send');
  assert.equal(mock.sent[0].groupName, 'Nhóm Lớp 9A');
  assert.match(mock.sent[0].message, /Phương trình bậc hai/);
  assert.match(mock.sent[0].message, /Bài 1–5/);

  assert.equal((await getLesson(autoLessonId)).status, 'sent');
  assert.equal((await getLesson(approvalLessonId)).status, 'pending_approval');
  assert.equal((await getLesson(postponedLessonId)).status, 'postponed');
  assert.equal((await getLesson(cancelledLessonId)).status, 'cancelled');

  // 3) Overdue lesson requires confirmation on /send, succeeds on /retry
  const overdueSendNoConfirm = await fetch(`${baseUrl}/api/lessons/${overdueLessonId}/send`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(overdueSendNoConfirm.status, 409);
  assert.equal(((await overdueSendNoConfirm.json()) as { code: string }).code, 'OVERDUE_CONFIRM_REQUIRED');
  assert.equal(mock.sent.length, 1);

  const overdueRetry = await fetch(`${baseUrl}/api/lessons/${overdueLessonId}/retry`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(overdueRetry.status, 200);
  assert.equal((await getLesson(overdueLessonId)).status, 'sent');
  assert.equal(mock.sent.length, 2);

  // 4) Scheduler status endpoint reports Vietnam timezone & last tick
  const statusRes = await fetch(`${baseUrl}/api/scheduler/status`, { headers: { Cookie: cookie } });
  assert.equal(statusRes.status, 200);
  const statusBody = (await statusRes.json()) as {
    running: boolean;
    timezone: string;
    overdueThresholdMinutes: number;
    lastTickAt: string | null;
  };
  assert.equal(statusBody.running, false);
  assert.equal(statusBody.timezone, 'Asia/Ho_Chi_Minh');
  assert.equal(statusBody.overdueThresholdMinutes, 120);
  assert.ok(statusBody.lastTickAt);
});

test('Phase 2B AC3: Edit lesson, postpone, resume, cancel, approve, filter & block sent edits', async (t) => {
  const dataDir = makeTempDir('nac-2b-queue-');
  let currentNow = new Date('2026-12-28T18:00:00+07:00');
  const mock = createMockZaloSender({ now: () => currentNow });

  const app = createApp({
    port: 0,
    dataDir,
    disableScheduler: true,
    silentLogs: true,
    zaloSender: mock.sender,
    now: () => currentNow,
    adminUsername: 'admin',
    adminPassword: 'StrongPassword!2B',
  });

  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const cookie = await login(baseUrl, 'admin', 'StrongPassword!2B');

  const clsRes = await fetch(`${baseUrl}/api/classes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      name: '10A',
      zalo_group_name: 'Phụ huynh 10A',
      default_end_time: '19:30',
      grace_minutes: 15,
    }),
  });
  const classId = ((await clsRes.json()) as { class: { id: number } }).class.id;

  const lessonA = insertLessonDirect(app.db, {
    classId,
    lessonDate: '2026-12-28',
    slotIndex: 1,
    topic: 'Hàm số bậc hai',
    homework: 'Bài 1',
    notes: 'Mang máy tính',
    nowIso: currentNow.toISOString(),
  });
  const lessonB = insertLessonDirect(app.db, {
    classId,
    lessonDate: '2026-12-28',
    slotIndex: 2,
    topic: 'Bất phương trình',
    status: 'pending_approval',
    nowIso: currentNow.toISOString(),
  });
  const lessonC = insertLessonDirect(app.db, {
    classId,
    lessonDate: '2026-12-28',
    slotIndex: 3,
    topic: 'Buổi hủy',
    nowIso: currentNow.toISOString(),
  });

  // Edit lesson A: clear homework & notes, change scheduled_send_at using VN local time
  const patchRes = await fetch(`${baseUrl}/api/lessons/${lessonA}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      topic: 'Hàm số bậc hai (đã sửa)',
      homework: '',
      notes: '',
      end_time: '20:00',
      scheduled_send_at: '2026-12-28T20:15',
    }),
  });
  assert.equal(patchRes.status, 200);
  const patchedA = ((await patchRes.json()) as { lesson: Lesson }).lesson;
  assert.equal(patchedA.topic, 'Hàm số bậc hai (đã sửa)');
  assert.equal(patchedA.homework, '');
  assert.equal(patchedA.notes, '');
  assert.equal(patchedA.end_time, '20:00');
  assert.equal(patchedA.scheduled_send_at, '2026-12-28T13:15:00.000Z'); // 20:15+07:00
  assert.doesNotMatch(patchedA.rendered_message, /Bài tập/i);
  assert.doesNotMatch(patchedA.rendered_message, /Lời dặn/i);

  // Set custom message and then clear it back to template
  const customRes = await fetch(`${baseUrl}/api/lessons/${lessonA}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ custom_message: 'Tin sửa tay riêng!' }),
  });
  assert.equal(((await customRes.json()) as { lesson: Lesson }).lesson.custom_message, 'Tin sửa tay riêng!');

  const clearCustomRes = await fetch(`${baseUrl}/api/lessons/${lessonA}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ custom_message: '   ' }),
  });
  assert.equal(((await clearCustomRes.json()) as { lesson: Lesson }).lesson.custom_message, null);

  // Postpone lesson A -> verify scheduler does NOT send it even at 20:15+07:00
  const postRes = await fetch(`${baseUrl}/api/lessons/${lessonA}/postpone`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(postRes.status, 200);
  assert.equal(((await postRes.json()) as { lesson: Lesson }).lesson.status, 'postponed');

  // Cancel lesson C -> verify manual send returns 409 LESSON_CANCELLED
  const cancelRes = await fetch(`${baseUrl}/api/lessons/${lessonC}/cancel`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(cancelRes.status, 200);
  assert.equal(((await cancelRes.json()) as { lesson: Lesson }).lesson.status, 'cancelled');

  const sendCancelled = await fetch(`${baseUrl}/api/lessons/${lessonC}/send`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(sendCancelled.status, 409);
  assert.equal(((await sendCancelled.json()) as { code: string }).code, 'LESSON_CANCELLED');

  // Advance time to 20:16+07:00 -> tick sends NOTHING (A is postponed, B is pending_approval, C is cancelled)
  currentNow = new Date('2026-12-28T20:16:00+07:00');
  const tickRes = await fetch(`${baseUrl}/api/scheduler/tick`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(((await tickRes.json()) as { sent: number }).sent, 0);
  assert.equal(mock.sent.length, 0);

  // Filter API checks
  const filterRes = await fetch(`${baseUrl}/api/lessons?status=pending_approval&classId=${classId}`, {
    headers: { Cookie: cookie },
  });
  const filtered = ((await filterRes.json()) as { lessons: Lesson[] }).lessons;
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, lessonB);

  // Approve B -> sends once, becomes sent
  const approveRes = await fetch(`${baseUrl}/api/lessons/${lessonB}/approve`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(approveRes.status, 200);
  assert.equal(((await approveRes.json()) as { lesson: Lesson }).lesson.status, 'sent');
  assert.equal(mock.sent.length, 1);

  // Cannot edit or cancel already sent lesson B
  const editSent = await fetch(`${baseUrl}/api/lessons/${lessonB}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ topic: 'Sửa sau khi gửi' }),
  });
  assert.equal(editSent.status, 409);

  // Resume lesson A to new time 20:30+07:00 -> tick at 20:30 sends it!
  const resumeRes = await fetch(`${baseUrl}/api/lessons/${lessonA}/resume`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ scheduled_send_at: '2026-12-28T20:30' }),
  });
  assert.equal(resumeRes.status, 200);
  assert.equal(((await resumeRes.json()) as { lesson: Lesson }).lesson.status, 'scheduled');

  currentNow = new Date('2026-12-28T20:30:00+07:00');
  const tickRes2 = await fetch(`${baseUrl}/api/scheduler/tick`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(((await tickRes2.json()) as { sent: number }).sent, 1);
  assert.equal(mock.sent.length, 2);
  assert.match(mock.sent[1].message, /Hàm số bậc hai \(đã sửa\)/);
});

test('Phase 2B AC4: Global & class-specific templates with conditional blocks, live preview & send-time application', async (t) => {
  // Unit check for both {var} and {{var}}
  const renderedSingle = renderLessonMessage(
    { className: '9A', lessonDate: '2026-12-28', topic: 'Viète', homework: '', notes: 'Lưu ý!' },
    'Lớp {class_name}: {topic}\n{{#if homework}}BT: {homework}\n{{/if}}{{#if notes}}Chú ý: {notes}{{/if}}',
  );
  assert.equal(renderedSingle, 'Lớp 9A: Viète\nChú ý: Lưu ý!');

  const renderedDouble = renderLessonMessage(
    { className: '9A', lessonDate: '2026-12-28', topic: 'Viète', homework: 'Bài 2', notes: '' },
    'Lớp {{class_name}} ({{end_time}}): {{topic}}\n{{#if homework}}BT: {{homework}}\n{{/if}}{{#if notes}}Chú ý: {{notes}}{{/if}}',
  );
  assert.equal(renderedDouble, 'Lớp 9A (): Viète\nBT: Bài 2');

  const dataDir = makeTempDir('nac-2b-tpl-');
  const now = new Date('2026-12-28T19:00:00+07:00');
  const mock = createMockZaloSender({ now: () => now });

  const app = createApp({
    port: 0,
    dataDir,
    disableScheduler: true,
    silentLogs: true,
    zaloSender: mock.sender,
    now: () => now,
    adminUsername: 'admin',
    adminPassword: 'StrongPassword!2B',
  });

  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const cookie = await login(baseUrl, 'admin', 'StrongPassword!2B');

  // Create two classes
  const mkClass = async (name: string, group: string) => {
    const r = await fetch(`${baseUrl}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ name, zalo_group_name: group, default_end_time: '19:30' }),
    });
    return ((await r.json()) as { class: { id: number } }).class.id;
  };
  const classA = await mkClass('8A', 'Lớp 8A');
  const classB = await mkClass('8B', 'Lớp 8B');

  const lessonA = insertLessonDirect(app.db, {
    classId: classA,
    lessonDate: '2026-12-28',
    topic: 'Đa thức',
    homework: 'Trang 12',
    notes: '',
    nowIso: now.toISOString(),
  });
  const lessonB = insertLessonDirect(app.db, {
    classId: classB,
    lessonDate: '2026-12-28',
    topic: 'Hằng đẳng thức',
    homework: '',
    notes: 'Ôn bài cũ',
    nowIso: now.toISOString(),
  });

  // Live preview API hides empty blocks
  const pvRes = await fetch(`${baseUrl}/api/templates/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      body: '[{{class_name}}] {{topic}}\n{{#if homework}}BTVN: {{homework}}\n{{/if}}{{#if notes}}Dặn: {{notes}}{{/if}}',
      class_name: '8A',
      topic: 'Đa thức',
      homework: '',
      notes: 'Nhớ mang sách',
    }),
  });
  assert.equal(pvRes.status, 200);
  assert.equal(((await pvRes.json()) as { rendered: string }).rendered, '[8A] Đa thức\nDặn: Nhớ mang sách');

  // Create global template
  const globalRes = await fetch(`${baseUrl}/api/templates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      class_id: null,
      name: 'Mẫu chung mới',
      body: '[CHUNG {{class_name}}] {{topic}}\n{{#if homework}}BTVN: {{homework}}\n{{/if}}{{#if notes}}Dặn: {{notes}}{{/if}}',
      is_active: true,
    }),
  });
  assert.equal(globalRes.status, 201);
  const globalBody = (await globalRes.json()) as { template: MessageTemplate; rerendered_count: number };
  assert.equal(globalBody.rerendered_count, 2);

  // Create class-specific template for 8A only
  const clsTplRes = await fetch(`${baseUrl}/api/templates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      class_id: classA,
      name: 'Mẫu riêng 8A',
      body: '[RIÊNG 8A] Học: {{topic}} ({{end_time}})\n{{#if homework}}BT riêng: {{homework}}{{/if}}',
      is_active: true,
    }),
  });
  assert.equal(clsTplRes.status, 201);
  const clsTplBody = (await clsTplRes.json()) as { template: MessageTemplate; rerendered_count: number };
  assert.equal(clsTplBody.rerendered_count, 1);

  // Send both -> 8A gets class template, 8B gets global template with empty homework hidden
  const sendA = await fetch(`${baseUrl}/api/lessons/${lessonA}/send`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  const sendB = await fetch(`${baseUrl}/api/lessons/${lessonB}/send`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(sendA.status, 200);
  assert.equal(sendB.status, 200);

  assert.equal(mock.sent[0].message, '[RIÊNG 8A] Học: Đa thức (19:30)\nBT riêng: Trang 12');
  assert.equal(mock.sent[1].message, '[CHUNG 8B] Hằng đẳng thức\nDặn: Ôn bài cũ');

  // Delete class template -> verify fallback works on a new unsent lesson
  const delRes = await fetch(`${baseUrl}/api/templates/${clsTplBody.template.id}`, {
    method: 'DELETE',
    headers: { Cookie: cookie },
  });
  assert.equal(delRes.status, 200);

  const lessonA2 = insertLessonDirect(app.db, {
    classId: classA,
    lessonDate: '2026-12-29',
    topic: 'Phân thức',
    nowIso: now.toISOString(),
  });
  const sendA2 = await fetch(`${baseUrl}/api/lessons/${lessonA2}/send`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(sendA2.status, 200);
  assert.equal(mock.sent[2].message, '[CHUNG 8A] Phân thức');
});

test('Phase 2B: Background scheduler timer starts and stops cleanly', async (t) => {
  const dataDir = makeTempDir('nac-2b-timer-');
  const mock = createMockZaloSender();
  const app = createApp({
    port: 0,
    dataDir,
    disableScheduler: false,
    silentLogs: true,
    zaloSender: mock.sender,
    adminUsername: 'admin',
    adminPassword: 'StrongPassword!2B',
  });

  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const cookie = await login(baseUrl, 'admin', 'StrongPassword!2B');

  const statusRes = await fetch(`${baseUrl}/api/scheduler/status`, { headers: { Cookie: cookie } });
  assert.equal(statusRes.status, 200);
  const body = (await statusRes.json()) as { running: boolean; timezone: string };
  assert.equal(body.running, true);
  assert.equal(body.timezone, 'Asia/Ho_Chi_Minh');
});
