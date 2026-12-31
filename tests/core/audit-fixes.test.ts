import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { createApp } from '../../server/src/app.js';
import { isWeakPassword, resolveConfig } from '../../server/src/core/config.js';
import { createLogger } from '../../server/src/core/logger.js';
import { parseScheduledSendAt, recoverStuckSendingLessons } from '../../server/src/modules/lessons/index.js';
import { createRealZaloSender, runRetentionCleanup } from '../../server/src/modules/zalo/index.js';
import { renderLessonMessage } from '../../shared/src/templateRenderer.js';
import type {
  ClassConfig,
  Lesson,
  MessageTemplate,
  SendLog,
  SystemDataSummary,
  ZaloSendInput,
  ZaloSendResult,
  ZaloSender,
} from '../../shared/src/contracts.js';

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
  assert.equal(res.status, 200, `Expected login 200, got ${res.status}`);
  return extractCookiePair(res.headers.get('set-cookie'));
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

test('FIX-01: isWeakPassword rejects placeholders and <12 chars; PUT /api/zalo/mode guards real and fake modes', async (t) => {
  assert.equal(isWeakPassword(undefined), true);
  assert.equal(isWeakPassword(''), true);
  assert.equal(isWeakPassword('   '), true);
  assert.equal(isWeakPassword('short123'), true);
  assert.equal(isWeakPassword('12345678901'), true); // 11 chars
  assert.equal(isWeakPassword('CHANGE_ME_TO_A_STRONG_PASSWORD'), true);
  assert.equal(isWeakPassword('change_me_to_a_strong_password'), true);
  assert.equal(isWeakPassword('CHANGE_ME_2026_TEMP'), true);
  assert.equal(isWeakPassword('admin123'), true);
  assert.equal(isWeakPassword('123456789012'), true);
  assert.equal(isWeakPassword('StrongPass!2026'), false);

  const dataDir = makeTempDir('nac-fix01-');
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';

  const app = createApp({
    port: 0,
    dataDir,
    desktopMode: false,
    zaloMode: 'dry-run',
    disableScheduler: true,
    silentLogs: true,
    adminUsername: 'admin',
    adminPassword: 'CHANGE_ME_TO_A_STRONG_PASSWORD',
  });

  t.after(async () => {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const base = `http://127.0.0.1:${port}`;
  const cookie = await apiLogin(base, 'admin', 'CHANGE_ME_TO_A_STRONG_PASSWORD');
  const headers = { 'Content-Type': 'application/json', Cookie: cookie };

  // Switching to 'real' with weak password -> 403 WEAK_ADMIN_PASSWORD
  const realRes = await fetch(`${base}/api/zalo/mode`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ mode: 'real' }),
  });
  assert.equal(realRes.status, 403);
  const realBody = (await realRes.json()) as { code: string };
  assert.equal(realBody.code, 'WEAK_ADMIN_PASSWORD');

  // Switching to 'fake' in production without desktopMode -> 403
  const fakeRes = await fetch(`${base}/api/zalo/mode`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ mode: 'fake' }),
  });
  assert.equal(fakeRes.status, 403);
  const fakeBody = (await fakeRes.json()) as { code: string };
  assert.equal(fakeBody.code, 'FORBIDDEN');
});

test('FIX-02: login rate limits (429 + Retry-After), enforces 16kb JSON / password caps, and caps sessions <= 100', async (t) => {
  const dataDir = makeTempDir('nac-fix02-');
  const creds = { adminUsername: 'admin', adminPassword: 'RateLimitPass!2026' };

  const app = createApp({
    port: 0,
    dataDir,
    desktopMode: false,
    zaloMode: 'dry-run',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });

  t.after(async () => {
    await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const base = `http://127.0.0.1:${port}`;

  // 1) Session cap <= 100 (create 105 sessions directly via authService)
  const tokens: string[] = [];
  for (let i = 0; i < 105; i++) {
    tokens.push(app.authService.createSession('admin'));
  }
  const aliveCount = tokens.filter((tok) => app.authService.getSession(tok) !== null).length;
  assert.equal(aliveCount, 100, 'Session map must stay bounded at <= 100');
  assert.equal(app.authService.getSession(tokens[0]), null, 'Oldest session should be evicted');
  assert.ok(app.authService.getSession(tokens[104]) !== null, 'Newest session should survive');

  // 2) Oversized login JSON (> 16kb) returns 413
  const oversizedRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'x'.repeat(20_000) }),
  });
  assert.equal(oversizedRes.status, 413);

  // 3) Very long password (> 256 chars) returns 401 quickly without hanging
  const longPassStart = Date.now();
  const longPassRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'p'.repeat(500) }),
  });
  assert.equal(longPassRes.status, 401);
  assert.ok(Date.now() - longPassStart < 2_000, 'Long password check must reject fast');

  // 4) Trigger remaining failures up to 10 total, then 11th returns 429 RATE_LIMITED + Retry-After
  for (let i = 0; i < 9; i++) {
    const r = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong-password' }),
    });
    assert.equal(r.status, 401, `Failure ${i + 2} should be 401`);
  }

  const limitedRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: creds.adminPassword }),
  });
  assert.equal(limitedRes.status, 429);
  const retryAfter = limitedRes.headers.get('retry-after');
  assert.ok(retryAfter && Number(retryAfter) > 0, `Expected positive Retry-After header, got ${retryAfter}`);
  const limitedBody = (await limitedRes.json()) as { code: string };
  assert.equal(limitedBody.code, 'RATE_LIMITED');
});

test('FIX-03: security headers, CSRF Origin/Sec-Fetch-Site rejection, and desktopMode Host DNS-rebinding protection', async (t) => {
  const dirServer = makeTempDir('nac-fix03-srv-');
  const dirDesktop = makeTempDir('nac-fix03-dsk-');
  const creds = { adminUsername: 'admin', adminPassword: 'SecurityHeaders!2026' };

  const serverApp = createApp({
    port: 0,
    dataDir: dirServer,
    desktopMode: false,
    zaloMode: 'dry-run',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });
  const desktopApp = createApp({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirDesktop,
    desktopMode: true,
    zaloMode: 'dry-run',
    disableScheduler: true,
    silentLogs: true,
  });

  t.after(async () => {
    await serverApp.close().catch(() => {});
    await desktopApp.close().catch(() => {});
    fs.rmSync(dirServer, { recursive: true, force: true });
    fs.rmSync(dirDesktop, { recursive: true, force: true });
  });

  const { port: sPort } = await serverApp.start();
  const { port: dPort } = await desktopApp.start();
  const sBase = `http://127.0.0.1:${sPort}`;

  // Security headers present on /api/health
  const healthRes = await fetch(`${sBase}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
  assert.equal(healthRes.headers.get('referrer-policy'), 'no-referrer');
  assert.ok(healthRes.headers.get('permissions-policy')?.includes('camera=()'));
  assert.ok(healthRes.headers.get('content-security-policy')?.includes("default-src 'self'"));

  // CSRF: cross-origin Origin header rejected with 403
  const evilOriginRes = await fetch(`${sBase}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ username: creds.adminUsername, password: creds.adminPassword }),
  });
  assert.equal(evilOriginRes.status, 403);
  assert.equal(((await evilOriginRes.json()) as { code: string }).code, 'CSRF_REJECTED');

  // CSRF: Sec-Fetch-Site: cross-site rejected with 403
  const crossSiteRes = await fetch(`${sBase}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
    body: JSON.stringify({ username: creds.adminUsername, password: creds.adminPassword }),
  });
  assert.equal(crossSiteRes.status, 403);
  assert.equal(((await crossSiteRes.json()) as { code: string }).code, 'CSRF_REJECTED');

  // Same-origin header still allowed
  const sameOriginRes = await fetch(`${sBase}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: `http://127.0.0.1:${sPort}`,
      'Sec-Fetch-Site': 'same-origin',
    },
    body: JSON.stringify({ username: creds.adminUsername, password: creds.adminPassword }),
  });
  assert.equal(sameOriginRes.status, 200);

  // desktopMode Host DNS-rebinding rejected with 403 FORBIDDEN_HOST
  const badHostStatus = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: dPort,
        path: '/api/health',
        method: 'GET',
        headers: { Host: 'evil.example:1234' },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
  assert.equal(badHostStatus.status, 403);
  assert.equal((JSON.parse(badHostStatus.body) as { code: string }).code, 'FORBIDDEN_HOST');
});

test('FIX-04 & FIX-10: RealZaloSender fails closed on missing header, unconfirmed send, and ignores friend-item- rows', { timeout: 60_000 }, async (t) => {
  const profileDir = makeTempDir('nac-fix04-prof-');
  const screenshotsDir = makeTempDir('nac-fix04-shots-');
  let scenario: 'missing_header' | 'stuck_composer' | 'friend_only' = 'missing_header';
  let sendCount = 0;

  const htmlForScenario = (mode: typeof scenario) => {
    if (mode === 'friend_only') {
      return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"></head><body>
        <input id="contact-search-input" type="text" />
        <div id="results">
          <div id="friend-item-999"><span class="conv-item-title__name">Lớp 9A</span></div>
        </div>
        <div id="header"><div class="header-title">Lớp 9A</div></div>
        <div id="richInput" contenteditable="true"></div>
        <button data-id="btn_Chat_Send">Gửi</button>
      </body></html>`;
    }
    if (mode === 'missing_header') {
      return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"></head><body>
        <input id="contact-search-input" type="text" />
        <div id="results">
          <div class="conv-item"><span class="conv-item-title__name">Lớp 9A</span></div>
        </div>
        <div id="header"></div>
        <div id="richInput" contenteditable="true"></div>
        <button data-id="btn_Chat_Send">Gửi</button>
        <script>
          document.querySelector('[data-id="btn_Chat_Send"]').addEventListener('click', () => {
            fetch('/__sent', { method: 'POST' });
          });
        </script>
      </body></html>`;
    }
    // stuck_composer: header matches, paste works, Send click does NOT clear #richInput or add bubble
    return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"></head><body>
      <input id="contact-search-input" type="text" />
      <div id="results">
        <div class="conv-item"><span class="conv-item-title__name">Lớp 9A</span></div>
      </div>
      <div id="header"><div class="header-title">Lớp 9A</div></div>
      <div id="richInput" contenteditable="true" style="min-height:40px"></div>
      <button data-id="btn_Chat_Send">Gửi</button>
      <script>
        const editor = document.getElementById('richInput');
        editor.addEventListener('paste', (e) => {
          e.preventDefault();
          const text = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
          editor.textContent = text;
        });
        document.querySelector('[data-id="btn_Chat_Send"]').addEventListener('click', () => {
          fetch('/__sent', { method: 'POST' });
          // Intentionally keep editor content intact & add no message bubble
        });
      </script>
    </body></html>`;
  };

  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/__sent') {
      sendCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmlForScenario(scenario));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const mockUrl = `http://127.0.0.1:${addr.port}`;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(profileDir, { recursive: true, force: true });
    fs.rmSync(screenshotsDir, { recursive: true, force: true });
  });

  // Case 1: Missing .header-title fails closed (ok: false, 0 sends, screenshot saved)
  scenario = 'missing_header';
  sendCount = 0;
  const sender1 = createRealZaloSender({
    profileDir,
    screenshotsDir,
    zaloUrl: mockUrl,
    headless: true,
    now: () => new Date(),
    logger: createLogger(true),
  });
  try {
    const res1 = await sender1.sendMessage({ groupName: 'Lớp 9A', message: 'Hello fail-closed' });
    assert.equal(res1.ok, false);
    assert.equal(res1.error_code, 'GROUP_NOT_FOUND');
    assert.equal(sendCount, 0, 'Missing header must block send before typing/clicking');
    assert.ok(res1.screenshot_path && fs.existsSync(res1.screenshot_path), 'Expected screenshot on missing header');
  } finally {
    await sender1.close?.();
  }

  // Case 2: Send click that does NOT clear #richInput returns SEND_FAILED + screenshot
  scenario = 'stuck_composer';
  sendCount = 0;
  const sender2 = createRealZaloSender({
    profileDir,
    screenshotsDir,
    zaloUrl: mockUrl,
    headless: true,
    now: () => new Date(),
    logger: createLogger(true),
  });
  try {
    const res2 = await sender2.sendMessage({ groupName: 'Lớp 9A', message: 'Hello stuck composer' });
    assert.equal(res2.ok, false);
    assert.equal(res2.error_code, 'SEND_FAILED');
    assert.equal(sendCount, 1);
    assert.ok(res2.screenshot_path && fs.existsSync(res2.screenshot_path), 'Expected screenshot on unconfirmed send');
  } finally {
    await sender2.close?.();
  }

  // Case 3: friend-item- excluded from group search match (FIX-10)
  scenario = 'friend_only';
  sendCount = 0;
  const sender3 = createRealZaloSender({
    profileDir,
    screenshotsDir,
    zaloUrl: mockUrl,
    headless: true,
    now: () => new Date(),
    logger: createLogger(true),
  });
  try {
    const res3 = await sender3.sendMessage({ groupName: 'Lớp 9A', message: 'Must not send to friend' });
    assert.equal(res3.ok, false);
    assert.equal(res3.error_code, 'GROUP_NOT_FOUND');
    assert.equal(sendCount, 0);
    assert.ok(res3.screenshot_path && fs.existsSync(res3.screenshot_path));
  } finally {
    await sender3.close?.();
  }
});

test('FIX-05: recoverStuckSendingLessons converts sending rows to failed on restart and unlocks retry/delete/reset', async (t) => {
  const dataDir = makeTempDir('nac-fix05-');
  const creds = { adminUsername: 'admin', adminPassword: 'RecoveryPassword!2026' };

  const app1 = createApp({
    port: 0,
    dataDir,
    zaloMode: 'dry-run',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });

  let stuckId = 0;
  try {
    const ts = new Date().toISOString();
    const clsId = Number(
      app1.db
        .prepare("INSERT INTO classes (name, zalo_group_name, default_end_time, grace_minutes, require_approval, active, created_at, updated_at) VALUES ('9A', 'Lớp 9A', '19:30', 15, 0, 1, ?, ?)")
        .run(ts, ts).lastInsertRowid,
    );
    stuckId = Number(
      app1.db
        .prepare("INSERT INTO lessons (class_id, lesson_date, slot_index, topic, rendered_message, end_time, scheduled_send_at, status, created_at, updated_at) VALUES (?, '2026-12-30', 1, 'Stuck', 'Msg', '19:30', ?, 'sending', ?, ?)")
        .run(clsId, ts, ts, ts).lastInsertRowid,
    );

    // Direct helper check on a second stuck row returns count >= 1
    assert.equal(recoverStuckSendingLessons(app1.db, ts), 1);
    const afterDirect = app1.db.prepare('SELECT status, last_error FROM lessons WHERE id = ?').get(stuckId) as {
      status: string;
      last_error: string | null;
    };
    assert.equal(afterDirect.status, 'failed');
    assert.ok(afterDirect.last_error && afterDirect.last_error.includes('khởi động lại'));

    // Re-mark as 'sending' to test createApp() startup recovery
    app1.db.prepare("UPDATE lessons SET status = 'sending', last_error = NULL WHERE id = ?").run(stuckId);
  } finally {
    await app1.close();
  }

  const app2 = createApp({
    port: 0,
    dataDir,
    zaloMode: 'dry-run',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });
  t.after(async () => {
    await app2.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app2.start();
  const base = `http://127.0.0.1:${port}`;
  const cookie = await apiLogin(base, creds.adminUsername, creds.adminPassword);

  const lesson = ((await (await fetch(`${base}/api/lessons/${stuckId}`, { headers: { Cookie: cookie } })).json()) as { lesson: Lesson }).lesson;
  assert.equal(lesson.status, 'failed');

  // Unlocked: Retry succeeds (dry-run), and Delete/Reset are no longer blocked
  const retryRes = await fetch(`${base}/api/lessons/${stuckId}/retry`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(retryRes.status, 200);
  const delRes = await fetch(`${base}/api/lessons/${stuckId}`, {
    method: 'DELETE',
    headers: { Cookie: cookie },
  });
  assert.equal(delRes.status, 200);
  const resetRes = await fetch(`${base}/api/system/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ confirm: true }),
  });
  assert.equal(resetRes.status, 200);
});

test('FIX-08 & FIX-09: app.close awaits active scheduler tick & closes keep-alive promptly; mode/reset return 409 during in-flight send', async (t) => {
  const dataDir = makeTempDir('nac-fix0809-');
  const creds = { adminUsername: 'admin', adminPassword: 'ConcurrencyPass!2026' };

  let releaseSend: (() => void) | null = null;
  let sendStarted: (() => void) | null = null;
  let sendCompleted = false;
  let sendStartedPromise = new Promise<void>((resolve) => { sendStarted = resolve; });

  const slowSender: ZaloSender = {
    async sendMessage(input: ZaloSendInput): Promise<ZaloSendResult> {
      sendStarted?.();
      await new Promise<void>((resolve) => { releaseSend = resolve; });
      sendCompleted = true;
      return {
        ok: true,
        mode: 'dry-run',
        dry_run: true,
        matched_group: input.groupName,
        sent_at: new Date().toISOString(),
      };
    },
    async getSessionStatus() {
      return { mode: 'dry-run', state: 'connected', message: 'ok', updated_at: new Date().toISOString() };
    },
    async getQrCode() {
      return { state: 'connected', qr_data_url: null, message: 'ok', updated_at: new Date().toISOString() };
    },
    async testSend(input) {
      return this.sendMessage(input);
    },
  };

  const fixedNow = new Date('2026-12-28T13:00:00.000Z'); // 20:00 VN
  const app = createApp({
    port: 0,
    dataDir,
    zaloMode: 'dry-run',
    schedulerIntervalMs: 60_000,
    zaloSender: slowSender,
    now: () => fixedNow,
    silentLogs: true,
    ...creds,
  });

  t.after(async () => {
    releaseSend?.();
    await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const base = `http://127.0.0.1:${port}`;
  const cookie = await apiLogin(base, creds.adminUsername, creds.adminPassword);

  const clsId = Number(
    app.db
      .prepare("INSERT INTO classes (name, zalo_group_name, default_end_time, grace_minutes, require_approval, active, created_at, updated_at) VALUES ('9A', 'Lớp 9A', '19:30', 15, 0, 1, ?, ?)")
      .run(fixedNow.toISOString(), fixedNow.toISOString()).lastInsertRowid,
  );
  const dueLessonId = Number(
    app.db
      .prepare("INSERT INTO lessons (class_id, lesson_date, slot_index, topic, rendered_message, end_time, scheduled_send_at, status, created_at, updated_at) VALUES (?, '2026-12-28', 1, 'Slow', 'Slow msg', '19:30', '2026-12-28T12:45:00.000Z', 'scheduled', ?, ?)")
      .run(clsId, fixedNow.toISOString(), fixedNow.toISOString()).lastInsertRowid,
  );

  // Trigger HTTP keep-alive connection to confirm close() doesn't hang
  const agent = new http.Agent({ keepAlive: true });
  await new Promise<void>((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: '/api/health', agent }, (res) => {
      res.resume();
      res.on('end', () => resolve());
    });
    req.on('error', reject);
  });

  // Trigger scheduler tick in background (starts slow send)
  const tickPromise = fetch(`${base}/api/scheduler/tick`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  await sendStartedPromise;

  // FIX-09: concurrent PUT /api/zalo/mode and POST /api/system/reset return 409 SEND_IN_PROGRESS
  const modeRes = await fetch(`${base}/api/zalo/mode`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ mode: 'dry-run' }),
  });
  assert.equal(modeRes.status, 409);
  assert.equal(((await modeRes.json()) as { code: string }).code, 'SEND_IN_PROGRESS');

  const resetRes = await fetch(`${base}/api/system/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ confirm: true }),
  });
  assert.equal(resetRes.status, 409);
  assert.equal(((await resetRes.json()) as { code: string }).code, 'SEND_IN_PROGRESS');

  // FIX-08: app.close() must await the in-flight tick cleanly before closing DB
  const closeStart = Date.now();
  const closePromise = app.close();
  setTimeout(() => releaseSend?.(), 150);
  await closePromise;
  const closeElapsed = Date.now() - closeStart;
  assert.equal(sendCompleted, true, 'scheduler.stop()/app.close() must await active runTick()');
  assert.ok(closeElapsed < 4_500, `app.close() should finish promptly even with keep-alive sockets (took ${closeElapsed}ms)`);

  agent.destroy();
  const tickOutcome = await tickPromise.catch(() => null);
  if (tickOutcome) {
    assert.equal(tickOutcome.status, 200);
  }
  assert.ok(dueLessonId > 0);
});

test('FIX-11 & FIX-19: Excel rejects non-ZIP magic bytes, handles sparse Z100000 / >5000 rows, rejects 1899-12-30 dates, handles formula errors, and exposes preview metadata', async (t) => {
  const dataDir = makeTempDir('nac-fix1119-');
  const creds = { adminUsername: 'admin', adminPassword: 'ExcelHardening!2026' };

  const app = createApp({
    port: 0,
    dataDir,
    zaloMode: 'dry-run',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });

  t.after(async () => {
    await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const base = `http://127.0.0.1:${port}`;
  const cookie = await apiLogin(base, creds.adminUsername, creds.adminPassword);
  const jsonHeaders = { 'Content-Type': 'application/json', Cookie: cookie };

  const cls = ((await (
    await fetch(`${base}/api/classes`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ name: '9A', zalo_group_name: 'Lớp 9A', default_end_time: '19:30' }),
    })
  ).json()) as { class: ClassConfig }).class;

  // 1) Non-ZIP .xlsx magic bytes rejected with 400
  const fakeZipForm = new FormData();
  fakeZipForm.append('file', xlsxBlob(Buffer.from('not-a-real-zip-file')), 'evil.xlsx');
  const fakeZipRes = await fetch(`${base}/api/excel/preview`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: fakeZipForm,
  });
  assert.equal(fakeZipRes.status, 400);
  assert.equal(((await fakeZipRes.json()) as { code: string }).code, 'INVALID_FILE_TYPE');

  // 2) Sparse sheet with cell at Z100000 finishes fast without hanging
  const sparseBuf = await makeWorkbookBuffer((wb) => {
    const ws = wb.addWorksheet('Sheet1');
    ws.addRow(['Lớp', 'Ngày học', 'Nội dung']);
    ws.addRow(['9A', '2026-12-28', 'Sparse ok']);
    ws.getCell('Z100000').value = 'far';
  });
  const sparseStart = Date.now();
  const sparseForm = new FormData();
  sparseForm.append('file', xlsxBlob(sparseBuf), 'sparse.xlsx');
  const sparseRes = await fetch(`${base}/api/excel/preview`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: sparseForm,
  });
  assert.equal(sparseRes.status, 200);
  assert.ok(Date.now() - sparseStart < 5_000, 'Sparse Z100000 sheet should finish quickly');

  // 3) > MAX_ROWS_PER_SHEET (5001 non-empty data rows) cleanly rejects with 400 EXCEL_LIMIT_EXCEEDED
  const bigBuf = await makeWorkbookBuffer((wb) => {
    const ws = wb.addWorksheet('Sheet1');
    ws.addRow(['Lớp', 'Ngày học', 'Nội dung']);
    for (let i = 0; i < 5001; i++) {
      ws.addRow(['9A', '2026-12-28', `Row ${i}`]);
    }
  });
  const bigForm = new FormData();
  bigForm.append('file', xlsxBlob(bigBuf), 'too-many-rows.xlsx');
  const bigRes = await fetch(`${base}/api/excel/preview`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: bigForm,
  });
  assert.equal(bigRes.status, 400);
  assert.equal(((await bigRes.json()) as { code: string }).code, 'EXCEL_LIMIT_EXCEEDED');

  // 4) Time-only 1899-12-30 cell in date column rejected as row error
  const timeDateBuf = await makeWorkbookBuffer((wb) => {
    const ws = wb.addWorksheet('Sheet1');
    ws.addRow(['Lớp', 'Ngày học', 'Nội dung']);
    ws.addRow(['9A', new Date(Date.UTC(1899, 11, 30, 19, 30)), 'Bad date']);
  });
  const timeDateForm = new FormData();
  timeDateForm.append('file', xlsxBlob(timeDateBuf), 'time-date.xlsx');
  const timeDateRes = await fetch(`${base}/api/excel/preview`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: timeDateForm,
  });
  assert.equal(timeDateRes.status, 200);
  const timeDateJson = (await timeDateRes.json()) as { errors: Array<{ message: string }>; summary: { newCount: number; errorCount: number } };
  assert.equal(timeDateJson.summary.newCount, 0);
  assert.equal(timeDateJson.summary.errorCount, 1);

  // 5) FIX-19: formula { error: '#DIV/0!' } never yields "[object Object]"
  const formulaErrBuf = await makeWorkbookBuffer((wb) => {
    const ws = wb.addWorksheet('Sheet1');
    ws.addRow(['Lớp', 'Ngày học', 'Nội dung', 'Bài tập']);
    ws.addRow(['9A', '2026-12-29', 'Formula test', { formula: '1/0', result: { error: '#DIV/0!' } }]);
  });
  const formulaErrForm = new FormData();
  formulaErrForm.append('file', xlsxBlob(formulaErrBuf), 'formula-err.xlsx');
  const formulaErrRes = await fetch(`${base}/api/excel/preview`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: formulaErrForm,
  });
  assert.equal(formulaErrRes.status, 200);
  const formulaErrJson = (await formulaErrRes.json()) as {
    items: Array<{ homework: string; rendered_message: string; existing_status: string | null; next_status: string; has_custom_message: boolean }>;
  };
  assert.equal(formulaErrJson.items.length, 1);
  assert.equal(formulaErrJson.items[0].homework, '');
  assert.equal(formulaErrJson.items[0].rendered_message.includes('[object Object]'), false);
  assert.equal(formulaErrJson.items[0].existing_status, null);
  assert.equal(formulaErrJson.items[0].next_status, 'scheduled');
  assert.equal(formulaErrJson.items[0].has_custom_message, false);

  // 6) FIX-19: preview existing lesson with custom_message exposes has_custom_message: true, existing_status, next_status
  const ts = new Date().toISOString();
  app.db
    .prepare("INSERT INTO lessons (class_id, lesson_date, slot_index, topic, end_time, scheduled_send_at, custom_message, rendered_message, status, created_at, updated_at) VALUES (?, '2026-12-30', 1, 'Old', '19:30', ?, 'Custom GV note', 'Old rendered', 'postponed', ?, ?)")
    .run(cls.id, ts, ts, ts);

  const existingBuf = await makeWorkbookBuffer((wb) => {
    const ws = wb.addWorksheet('Sheet1');
    ws.addRow(['Lớp', 'Ngày học', 'Nội dung']);
    ws.addRow(['9A', '2026-12-30', 'Updated topic']);
  });
  const existingForm = new FormData();
  existingForm.append('file', xlsxBlob(existingBuf), 'existing.xlsx');
  const existingRes = await fetch(`${base}/api/excel/preview`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: existingForm,
  });
  assert.equal(existingRes.status, 200);
  const existingJson = (await existingRes.json()) as {
    items: Array<{ action: string; existing_status: string | null; next_status: string; has_custom_message: boolean }>;
  };
  assert.equal(existingJson.items[0].action, 'update');
  assert.equal(existingJson.items[0].has_custom_message, true);
  assert.equal(existingJson.items[0].existing_status, 'postponed');
  assert.equal(existingJson.items[0].next_status, 'postponed');
});

test('FIX-12, FIX-16, FIX-17, FIX-18, UPG-03, UPG-04: summary template count, max lengths, retry guards, strict template boolean & nested #if, unknown {SGK}, calendar date & env parsing, logs pagination', async (t) => {
  const dataDir = makeTempDir('nac-fix1218-');
  const creds = { adminUsername: 'admin', adminPassword: 'AuditFixesPass!2026' };

  // FIX-18: parseZaloMode typo throws, empty PORT="" falls back to 3001
  const prevPort = process.env.PORT;
  const prevZaloMode = process.env.ZALO_MODE;
  process.env.PORT = '';
  process.env.ZALO_MODE = 'invalid-typo-mode';
  try {
    assert.throws(() => resolveConfig({}), /Invalid ZALO_MODE/);
    delete process.env.ZALO_MODE;
    const cfg = resolveConfig({ dataDir });
    assert.equal(cfg.port, 3001);
  } finally {
    if (prevPort === undefined) delete process.env.PORT;
    else process.env.PORT = prevPort;
    if (prevZaloMode === undefined) delete process.env.ZALO_MODE;
    else process.env.ZALO_MODE = prevZaloMode;
  }

  // FIX-18: invalid calendar date rejected
  assert.throws(() => parseScheduledSendAt('2026-02-31T19:30'));
  assert.throws(() => parseScheduledSendAt('2026-02-31T19:30:00Z'));

  const app = createApp({
    port: 0,
    dataDir,
    zaloMode: 'dry-run',
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });

  t.after(async () => {
    await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const base = `http://127.0.0.1:${port}`;
  const cookie = await apiLogin(base, creds.adminUsername, creds.adminPassword);
  const headers = { 'Content-Type': 'application/json', Cookie: cookie };

  // FIX-12: untouched default global template -> summary.templates === 0
  const sum0 = ((await (await fetch(`${base}/api/system/summary`, { headers: { Cookie: cookie } })).json()) as { summary: SystemDataSummary }).summary;
  assert.equal(sum0.templates, 0);

  // FIX-17: deleting last global template -> 409 LAST_GLOBAL_TEMPLATE
  const tplList = (await (await fetch(`${base}/api/templates`, { headers: { Cookie: cookie } })).json()) as {
    templates: MessageTemplate[];
  };
  assert.equal(tplList.templates.length, 1);
  const defaultTplId = tplList.templates[0].id;
  const delLastGlobal = await fetch(`${base}/api/templates/${defaultTplId}`, {
    method: 'DELETE',
    headers: { Cookie: cookie },
  });
  assert.equal(delLastGlobal.status, 409);
  assert.equal(((await delLastGlobal.json()) as { code: string }).code, 'LAST_GLOBAL_TEMPLATE');

  // FIX-17: is_active: "false" returns 400
  const badBool = await fetch(`${base}/api/templates`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'Bad Bool', body: 'Hello {{topic}}', is_active: 'false' }),
  });
  assert.equal(badBool.status, 400);

  // FIX-12: editing default global template increments custom template count to 1
  const editGlobal = await fetch(`${base}/api/templates/${defaultTplId}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ body: 'Lớp {{class_name}}: {{topic}} ({SGK})' }),
  });
  assert.equal(editGlobal.status, 200);
  const sum1 = ((await (await fetch(`${base}/api/system/summary`, { headers: { Cookie: cookie } })).json()) as { summary: SystemDataSummary }).summary;
  assert.equal(sum1.templates, 1);

  // FIX-17 & UPG-03: nested {{#if}}, unknown {SGK} preserved, shared renderer matches server preview identically
  const nestedTpl = [
    'Lớp {{class_name}}',
    '{{#if homework}}BT: {{homework}}{{#if notes}} | Lưu ý: {{notes}}{{/if}}{{/if}}',
    'Ghi chú: {SGK}',
  ].join('\n');
  const sampleInput = {
    className: '9A',
    lessonDate: '2026-12-28',
    topic: 'Hình học',
    homework: 'Bài 1-3',
    notes: 'Mang thước',
    endTime: '19:30',
  };
  const sharedRendered = renderLessonMessage(sampleInput, nestedTpl);
  assert.equal(sharedRendered.includes('BT: Bài 1-3 | Lưu ý: Mang thước'), true);
  assert.equal(sharedRendered.includes('{SGK}'), true);
  assert.equal(sharedRendered.includes('{{#if'), false);
  assert.equal(sharedRendered.includes('{{/if}}'), false);

  const previewRes = await fetch(`${base}/api/templates/preview`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      body: nestedTpl,
      class_name: sampleInput.className,
      lesson_date: sampleInput.lessonDate,
      topic: sampleInput.topic,
      homework: sampleInput.homework,
      notes: sampleInput.notes,
      end_time: sampleInput.endTime,
    }),
  });
  assert.equal(previewRes.status, 200);
  const previewBody = (await previewRes.json()) as { rendered: string };
  assert.equal(previewBody.rendered, sharedRendered);

  // Nested {{#if}} when inner var is empty
  const noNotesRendered = renderLessonMessage({ ...sampleInput, notes: '' }, nestedTpl);
  assert.equal(noNotesRendered.includes('BT: Bài 1-3'), true);
  assert.equal(noNotesRendered.includes('Lưu ý:'), false);
  assert.equal(noNotesRendered.includes('{SGK}'), true);

  // FIX-16: max length validation on test-send
  const longTestMsg = await fetch(`${base}/api/zalo/test-send`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ groupName: 'Nhóm Test', message: 'a'.repeat(4001) }),
  });
  assert.equal(longTestMsg.status, 400);

  const longTestGroup = await fetch(`${base}/api/zalo/test-send`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ groupName: 'g'.repeat(201), message: 'ok' }),
  });
  assert.equal(longTestGroup.status, 400);

  // Create class + lessons for FIX-16 retry & PATCH validation
  const cls = ((await (
    await fetch(`${base}/api/classes`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '9A', zalo_group_name: 'Lớp 9A', default_end_time: '19:30' }),
    })
  ).json()) as { class: ClassConfig }).class;
  const ts = new Date().toISOString();
  const idPostponed = Number(
    app.db
      .prepare("INSERT INTO lessons (class_id, lesson_date, slot_index, topic, end_time, scheduled_send_at, status, created_at, updated_at) VALUES (?, '2026-12-28', 1, 'Post', '19:30', ?, 'postponed', ?, ?)")
      .run(cls.id, ts, ts, ts).lastInsertRowid,
  );
  const idPending = Number(
    app.db
      .prepare("INSERT INTO lessons (class_id, lesson_date, slot_index, topic, end_time, scheduled_send_at, status, created_at, updated_at) VALUES (?, '2026-12-29', 1, 'Pend', '19:30', ?, 'pending_approval', ?, ?)")
      .run(cls.id, ts, ts, ts).lastInsertRowid,
  );

  // FIX-16: PATCH /api/lessons/:id max length validation (400)
  const patchTooLong = await fetch(`${base}/api/lessons/${idPostponed}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ custom_message: 'm'.repeat(4001) }),
  });
  assert.equal(patchTooLong.status, 400);

  const patchTopicTooLong = await fetch(`${base}/api/lessons/${idPostponed}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ topic: 't'.repeat(501) }),
  });
  assert.equal(patchTopicTooLong.status, 400);

  // FIX-16: /retry on postponed & pending_approval returns 409 INVALID_STATUS
  const retryPostponed = await fetch(`${base}/api/lessons/${idPostponed}/retry`, { method: 'POST', headers: { Cookie: cookie } });
  assert.equal(retryPostponed.status, 409);
  assert.equal(((await retryPostponed.json()) as { code: string }).code, 'INVALID_STATUS');

  const retryPending = await fetch(`${base}/api/lessons/${idPending}/retry`, { method: 'POST', headers: { Cookie: cookie } });
  assert.equal(retryPending.status, 409);
  assert.equal(((await retryPending.json()) as { code: string }).code, 'INVALID_STATUS');

  // UPG-04: GET /api/zalo/logs?limit=2&offset=2 pagination + hasMore
  for (let i = 1; i <= 5; i++) {
    app.db
      .prepare("INSERT INTO send_logs (lesson_id, class_id, zalo_group_name, message, mode, dry_run, is_test, status, created_at) VALUES (NULL, ?, 'Lớp 9A', ?, 'dry-run', 1, 1, 'sent', ?)")
      .run(cls.id, `Log #${i}`, ts);
  }
  const page1 = (await (await fetch(`${base}/api/zalo/logs?limit=2&offset=0`, { headers: { Cookie: cookie } })).json()) as {
    logs: SendLog[];
    hasMore: boolean;
    offset: number;
    limit: number;
  };
  assert.equal(page1.logs.length, 2);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.offset, 0);
  assert.equal(page1.limit, 2);

  const page2 = (await (await fetch(`${base}/api/zalo/logs?limit=2&offset=2`, { headers: { Cookie: cookie } })).json()) as {
    logs: SendLog[];
    hasMore: boolean;
    offset: number;
    limit: number;
  };
  assert.equal(page2.logs.length, 2);
  assert.equal(page2.hasMore, true);
  assert.equal(page2.offset, 2);
  assert.notEqual(page1.logs[0].id, page2.logs[0].id);

  const page3 = (await (await fetch(`${base}/api/zalo/logs?limit=2&offset=4`, { headers: { Cookie: cookie } })).json()) as {
    logs: SendLog[];
    hasMore: boolean;
  };
  assert.equal(page3.logs.length, 1);
  assert.equal(page3.hasMore, false);
});

test('UPG-01 & UPG-02: /api/health returns 503 when DB closed; retention cleanup preserves referenced screenshots; scheduler short-circuits on NOT_LOGGED_IN', async (t) => {
  const dataDir = makeTempDir('nac-upg0102-');
  const creds = { adminUsername: 'admin', adminPassword: 'UpgradePass!2026' };

  let callCount = 0;
  const failingSender: ZaloSender = {
    async sendMessage() {
      callCount += 1;
      return {
        ok: false,
        mode: 'fake',
        dry_run: false,
        error_code: 'NOT_LOGGED_IN',
        error_message: 'Mock not logged in',
      };
    },
    async getSessionStatus() {
      return { mode: 'fake', state: 'qr_required', message: 'need qr', updated_at: new Date().toISOString() };
    },
    async getQrCode() {
      return { state: 'qr_required', qr_data_url: null, message: 'need qr', updated_at: new Date().toISOString() };
    },
    async testSend(input) {
      return this.sendMessage(input);
    },
  };

  const fixedNow = new Date('2026-12-28T13:00:00.000Z');
  const app = createApp({
    port: 0,
    dataDir,
    zaloMode: 'fake',
    zaloSender: failingSender,
    disableScheduler: true,
    silentLogs: true,
    now: () => fixedNow,
    ...creds,
  });

  t.after(async () => {
    await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { port } = await app.start();
  const base = `http://127.0.0.1:${port}`;
  const cookie = await apiLogin(base, creds.adminUsername, creds.adminPassword);

  // UPG-01: runRetentionCleanup removes expired unreferenced screenshot, preserves referenced & recent ones
  const refShot = path.join(app.config.screenshotsDir, 'referenced-old.png');
  const unrefOldShot = path.join(app.config.screenshotsDir, 'unreferenced-old.png');
  const unrefNewShot = path.join(app.config.screenshotsDir, 'unreferenced-new.png');
  fs.writeFileSync(refShot, 'png-ref');
  fs.writeFileSync(unrefOldShot, 'png-old');
  fs.writeFileSync(unrefNewShot, 'png-new');

  const oldDate = new Date(fixedNow.getTime() - 40 * 24 * 60 * 60 * 1000);
  fs.utimesSync(refShot, oldDate, oldDate);
  fs.utimesSync(unrefOldShot, oldDate, oldDate);
  fs.utimesSync(unrefNewShot, fixedNow, fixedNow);

  app.db
    .prepare("INSERT INTO send_logs (lesson_id, class_id, zalo_group_name, message, mode, dry_run, is_test, status, screenshot_path, created_at) VALUES (NULL, NULL, 'G', 'M', 'fake', 0, 1, 'failed', 'referenced-old.png', ?)")
    .run(fixedNow.toISOString());

  const cleanupRes = runRetentionCleanup(app.db, app.config.screenshotsDir, {
    screenshotRetentionDays: 30,
    sendLogRetentionDays: 90,
    now: () => fixedNow,
  });
  assert.equal(cleanupRes.deletedScreenshots, 1);
  assert.equal(fs.existsSync(refShot), true, 'Referenced old screenshot must be preserved');
  assert.equal(fs.existsSync(unrefOldShot), false, 'Expired unreferenced screenshot must be deleted');
  assert.equal(fs.existsSync(unrefNewShot), true, 'Recent unreferenced screenshot must be preserved');

  // UPG-02: Scheduler short-circuits remaining due lessons on NOT_LOGGED_IN within same tick
  const ts = fixedNow.toISOString();
  const clsId = Number(
    app.db
      .prepare("INSERT INTO classes (name, zalo_group_name, default_end_time, grace_minutes, require_approval, active, created_at, updated_at) VALUES ('9A', 'Lớp 9A', '19:30', 15, 0, 1, ?, ?)")
      .run(ts, ts).lastInsertRowid,
  );
  for (let i = 1; i <= 3; i++) {
    app.db
      .prepare("INSERT INTO lessons (class_id, lesson_date, slot_index, topic, rendered_message, end_time, scheduled_send_at, status, created_at, updated_at) VALUES (?, '2026-12-28', ?, ?, 'Msg', '19:30', '2026-12-28T12:45:00.000Z', 'scheduled', ?, ?)")
      .run(clsId, i, `Lesson ${i}`, ts, ts);
  }

  const tickRes = await fetch(`${base}/api/scheduler/tick`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(tickRes.status, 200);
  const tickJson = (await tickRes.json()) as {
    checked: number;
    failed: number;
    processed: Array<{ action: string; detail?: string }>;
  };
  assert.equal(tickJson.checked, 3);
  assert.equal(tickJson.failed, 1);
  assert.equal(callCount, 1, 'Scheduler must short-circuit after first NOT_LOGGED_IN error');
  assert.equal(
    tickJson.processed.filter((p) => p.action === 'skipped' && p.detail === 'short_circuit:NOT_LOGGED_IN').length,
    2,
  );

  // UPG-01: /api/health returns 503 when DB is closed
  app.db.close();
  const healthDown = await fetch(`${base}/api/health`);
  assert.equal(healthDown.status, 503);
  assert.equal(((await healthDown.json()) as { ok: boolean; code: string }).ok, false);
});

test('Static guards verify FIX-06, FIX-07, FIX-13, FIX-24, UPG-05 configs exist', () => {
  const root = process.cwd();
  const desktopMain = fs.readFileSync(path.join(root, 'desktop', 'main.ts'), 'utf8');
  assert.match(desktopMain, /assertTrustedIpcSender/);
  assert.match(desktopMain, /will-navigate/);
  assert.match(desktopMain, /allowedExcelPaths/);
  assert.match(desktopMain, /MAX_EXCEL_BYTES/);
  assert.match(desktopMain, /before-quit/);
  assert.match(desktopMain, /event\.preventDefault\(\)/);

  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /USER /);
  assert.doesNotMatch(dockerfile, /CMD\s+\["npm",\s*"start"\]/);

  const compose = fs.readFileSync(path.join(root, 'docker-compose.yml'), 'utf8');
  assert.match(compose, /127\.0\.0\.1:/);
  assert.match(compose, /init:\s*true/);
  assert.match(compose, /no-new-privileges/);

  const dockerignore = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8');
  assert.match(dockerignore, /release/);
  assert.match(dockerignore, /desktop/);

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  assert.equal(pkg.dependencies.react, undefined, 'react should be in devDependencies');
  assert.ok(pkg.devDependencies.react, 'react must exist in devDependencies');
  assert.equal(fs.existsSync(path.join(root, '.github', 'workflows', 'ci.yml')), true, 'CI workflow must exist');
});
