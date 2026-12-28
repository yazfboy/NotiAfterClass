import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../../server/src/app.js';
import { TIMEZONE, type ClassConfig, type HealthResponse } from '../../shared/src/contracts.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function extractCookiePair(setCookieHeader: string | null): string {
  assert.ok(setCookieHeader, 'Expected Set-Cookie header');
  const firstPart = setCookieHeader.split(';')[0]?.trim();
  assert.ok(firstPart && firstPart.includes('='), 'Expected valid cookie key=value');
  return firstPart;
}

test('health endpoint returns 200 with Asia/Ho_Chi_Minh timezone', async () => {
  const dataDir = makeTempDir('nac-health-');
  const instance = createApp({
    port: 0,
    dataDir,
    disableScheduler: true,
    silentLogs: true,
    zaloMode: 'fake',
    adminUsername: 'testadmin',
    adminPassword: 'StrongPassword!123',
  });

  try {
    const { port } = await instance.start();
    const res = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as HealthResponse;
    assert.equal(body.ok, true);
    assert.equal(body.timezone, TIMEZONE);
    assert.equal(body.timezone, 'Asia/Ho_Chi_Minh');
    assert.equal(body.zalo_mode, 'fake');
    assert.ok(Date.parse(body.timestamp) > 0);
  } finally {
    await instance.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('auth protects all management & module routes, issues HttpOnly cookie, rejects bad password, and revokes on logout', async () => {
  const dataDir = makeTempDir('nac-auth-');
  const instance = createApp({
    port: 0,
    dataDir,
    disableScheduler: true,
    silentLogs: true,
    zaloMode: 'fake',
    adminUsername: 'teacher-admin',
    adminPassword: 'SecretPass#2026',
  });

  try {
    const { port } = await instance.start();
    const base = `http://127.0.0.1:${port}`;

    const protectedPaths: Array<{ method: string; path: string }> = [
      { method: 'GET', path: '/api/auth/me' },
      { method: 'POST', path: '/api/auth/logout' },
      { method: 'GET', path: '/api/classes' },
      { method: 'POST', path: '/api/classes' },
      { method: 'GET', path: '/api/excel' },
      { method: 'POST', path: '/api/excel/preview' },
      { method: 'GET', path: '/api/lessons' },
      { method: 'POST', path: '/api/lessons/1/send' },
      { method: 'GET', path: '/api/templates' },
      { method: 'GET', path: '/api/scheduler' },
      { method: 'GET', path: '/api/zalo' },
      { method: 'GET', path: '/api/zalo/qr' },
      { method: 'GET', path: '/api/nonexistent' },
    ];

    for (const item of protectedPaths) {
      const res = await fetch(`${base}${item.path}`, { method: item.method });
      assert.equal(res.status, 401, `${item.method} ${item.path} must return 401 when unauthenticated`);
    }

    // Wrong password
    const badRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'teacher-admin', password: 'wrong-password' }),
    });
    assert.equal(badRes.status, 401);
    assert.equal(badRes.headers.get('set-cookie'), null);

    // Wrong username
    const badUserRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'other', password: 'SecretPass#2026' }),
    });
    assert.equal(badUserRes.status, 401);
    assert.equal(badUserRes.headers.get('set-cookie'), null);

    // Valid login
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'teacher-admin', password: 'SecretPass#2026' }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie');
    assert.ok(setCookie, 'Expected Set-Cookie on login');
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Path=\//i);
    const cookie = extractCookiePair(setCookie);

    // /api/auth/me works with cookie
    const meRes = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } });
    assert.equal(meRes.status, 200);
    const meData = (await meRes.json()) as { user: { username: string } };
    assert.equal(meData.user.username, 'teacher-admin');

    // Stub module roots respond 200 when authenticated
    for (const mod of ['excel', 'lessons', 'templates', 'scheduler', 'zalo']) {
      const modRes = await fetch(`${base}/api/${mod}`, { headers: { Cookie: cookie } });
      assert.equal(modRes.status, 200, `/api/${mod} should return 200 when authenticated`);
    }

    // Excel preview route is implemented (Phase 2A): authenticated request without file returns 400
    const subRes = await fetch(`${base}/api/excel/preview`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(subRes.status, 400);

    // Unknown API route returns JSON 404 when authenticated
    const notFoundRes = await fetch(`${base}/api/nonexistent`, { headers: { Cookie: cookie } });
    assert.equal(notFoundRes.status, 404);

    // Logout revokes session
    const logoutRes = await fetch(`${base}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(logoutRes.status, 200);
    const clearedCookie = logoutRes.headers.get('set-cookie');
    assert.ok(clearedCookie && /Max-Age=0/i.test(clearedCookie));

    // Reusing revoked cookie returns 401
    const afterLogoutRes = await fetch(`${base}/api/classes`, { headers: { Cookie: cookie } });
    assert.equal(afterLogoutRes.status, 401);
  } finally {
    await instance.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('classes CRUD validates input, handles duplicates/FK, and persists across server restart', async () => {
  const dataDir = makeTempDir('nac-classes-');
  const creds = { adminUsername: 'admin', adminPassword: 'Password@123' };

  async function login(base: string): Promise<string> {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: creds.adminUsername, password: creds.adminPassword }),
    });
    assert.equal(res.status, 200);
    return extractCookiePair(res.headers.get('set-cookie'));
  }

  let createdId = 0;

  // Instance 1: Create, validate, update
  const app1 = createApp({
    port: 0,
    dataDir,
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });

  try {
    const { port } = await app1.start();
    const base = `http://127.0.0.1:${port}`;
    const cookie = await login(base);

    // Validation errors
    const invalidTime = await fetch(`${base}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ name: '9A', zalo_group_name: 'Lớp 9A', default_end_time: '25:99' }),
    });
    assert.equal(invalidTime.status, 400);

    const invalidGrace = await fetch(`${base}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: '9A',
        zalo_group_name: 'Lớp 9A',
        default_end_time: '19:30',
        grace_minutes: -5,
      }),
    });
    assert.equal(invalidGrace.status, 400);

    // Create class 9A (with surrounding whitespace trimmed)
    const createRes = await fetch(`${base}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: '  9A  ',
        zalo_group_name: '  Lớp 9A  ',
        default_end_time: '19:30',
        grace_minutes: 20,
        require_approval: true,
      }),
    });
    assert.equal(createRes.status, 201);
    const created = ((await createRes.json()) as { class: ClassConfig }).class;
    createdId = created.id;
    assert.equal(created.name, '9A');
    assert.equal(created.zalo_group_name, 'Lớp 9A');
    assert.equal(created.default_end_time, '19:30');
    assert.equal(created.grace_minutes, 20);
    assert.equal(created.require_approval, true);
    assert.equal(created.active, true);

    // Duplicate name (case-insensitive) -> 409
    const dupRes = await fetch(`${base}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: '9a',
        zalo_group_name: 'Lớp 9A khác',
        default_end_time: '20:00',
      }),
    });
    assert.equal(dupRes.status, 409);

    // Create class 8B for deletion test
    const create8B = await fetch(`${base}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: '8B',
        zalo_group_name: 'Lớp 8B',
        default_end_time: '18:00',
      }),
    });
    assert.equal(create8B.status, 201);
    const class8B = ((await create8B.json()) as { class: ClassConfig }).class;
    assert.equal(class8B.grace_minutes, 15);
    assert.equal(class8B.require_approval, false);

    // Update class 9A via PUT
    const updateRes = await fetch(`${base}/api/classes/${createdId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        zalo_group_name: 'Lớp 9A Toán',
        grace_minutes: 10,
        require_approval: false,
      }),
    });
    assert.equal(updateRes.status, 200);
    const updated = ((await updateRes.json()) as { class: ClassConfig }).class;
    assert.equal(updated.zalo_group_name, 'Lớp 9A Toán');
    assert.equal(updated.grace_minutes, 10);
    assert.equal(updated.require_approval, false);

    // Delete class 8B succeeds
    const del8B = await fetch(`${base}/api/classes/${class8B.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(del8B.status, 200);
  } finally {
    await app1.close();
  }

  // Instance 2: Restart against same dataDir and verify persistence
  const app2 = createApp({
    port: 0,
    dataDir,
    disableScheduler: true,
    silentLogs: true,
    ...creds,
  });

  try {
    const { port } = await app2.start();
    const base = `http://127.0.0.1:${port}`;
    const cookie = await login(base);

    const listRes = await fetch(`${base}/api/classes`, { headers: { Cookie: cookie } });
    assert.equal(listRes.status, 200);
    const list = ((await listRes.json()) as { classes: ClassConfig[] }).classes;
    assert.equal(list.length, 1);
    assert.equal(list[0].id, createdId);
    assert.equal(list[0].name, '9A');
    assert.equal(list[0].zalo_group_name, 'Lớp 9A Toán');
    assert.equal(list[0].default_end_time, '19:30');
    assert.equal(list[0].grace_minutes, 10);
    assert.equal(list[0].require_approval, false);

    // Link a lesson directly in DB to ensure FK protection returns 409 on delete
    const ts = new Date().toISOString();
    app2.db
      .prepare(
        `INSERT INTO lessons (class_id, lesson_date, slot_index, topic, end_time, scheduled_send_at, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(createdId, '2026-12-28', 1, 'Định lý Viète', '19:30', ts, 'scheduled', ts, ts);

    const delLinked = await fetch(`${base}/api/classes/${createdId}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(delLinked.status, 409);

    // 404 on unknown id
    const missingRes = await fetch(`${base}/api/classes/999999`, { headers: { Cookie: cookie } });
    assert.equal(missingRes.status, 404);
  } finally {
    await app2.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
