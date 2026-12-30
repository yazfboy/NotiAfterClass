import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../../server/src/app.js';
import { resolveBrowserLaunchOptions } from '../../server/src/modules/zalo/index.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('desktopMode auto-authenticates loopback requests while server mode still returns 401', async (t) => {
  const dirDesktop = makeTempDir('nac-desktop-auth-');
  const dirServer = makeTempDir('nac-server-auth-');

  const desktopApp = createApp({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirDesktop,
    desktopMode: true,
    disableScheduler: true,
    silentLogs: true,
  });

  const serverApp = createApp({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirServer,
    desktopMode: false,
    disableScheduler: true,
    silentLogs: true,
  });

  t.after(async () => {
    await desktopApp.close();
    await serverApp.close();
    fs.rmSync(dirDesktop, { recursive: true, force: true });
    fs.rmSync(dirServer, { recursive: true, force: true });
  });

  const { port: dPort } = await desktopApp.start();
  const { port: sPort } = await serverApp.start();

  // Desktop health & auto-auth
  const dHealth = await (await fetch(`http://127.0.0.1:${dPort}/api/health`)).json() as {
    ok: boolean;
    desktop_mode: boolean;
    zalo_mode: string;
  };
  assert.equal(dHealth.ok, true);
  assert.equal(dHealth.desktop_mode, true);
  assert.equal(dHealth.zalo_mode, 'dry-run');

  const dMe = await fetch(`http://127.0.0.1:${dPort}/api/auth/me`);
  assert.equal(dMe.status, 200);

  const dClasses = await fetch(`http://127.0.0.1:${dPort}/api/classes`);
  assert.equal(dClasses.status, 200);

  // Server mode stays strictly protected
  const sHealth = await (await fetch(`http://127.0.0.1:${sPort}/api/health`)).json() as {
    desktop_mode: boolean;
  };
  assert.equal(sHealth.desktop_mode, false);

  const sMe = await fetch(`http://127.0.0.1:${sPort}/api/auth/me`);
  assert.equal(sMe.status, 401);
});

test('PUT /api/zalo/mode persists across restart in desktopMode and detects local browser', async (t) => {
  const dir = makeTempDir('nac-desktop-mode-persist-');
  const prevEnvMode = process.env.ZALO_MODE;
  delete process.env.ZALO_MODE;

  t.after(() => {
    if (prevEnvMode !== undefined) {
      process.env.ZALO_MODE = prevEnvMode;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app1 = createApp({
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    desktopMode: true,
    disableScheduler: true,
    silentLogs: true,
  });

  const { port: p1 } = await app1.start();
  try {
    const badRes = await fetch(`http://127.0.0.1:${p1}/api/zalo/mode`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'invalid' }),
    });
    assert.equal(badRes.status, 400);

    const switchRes = await fetch(`http://127.0.0.1:${p1}/api/zalo/mode`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'fake' }),
    });
    assert.equal(switchRes.status, 200);
    const switchJson = await switchRes.json() as { mode: string; status: { mode: string; browserLabel?: string | null } };
    assert.equal(switchJson.mode, 'fake');
    assert.equal(switchJson.status.mode, 'fake');

    const healthAfter = await (await fetch(`http://127.0.0.1:${p1}/api/health`)).json() as { zalo_mode: string };
    assert.equal(healthAfter.zalo_mode, 'fake');
  } finally {
    await app1.close();
  }

  // Restart and confirm saved mode is restored automatically
  const app2 = createApp({
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    desktopMode: true,
    disableScheduler: true,
    silentLogs: true,
  });
  const { port: p2 } = await app2.start();
  try {
    const statusJson = await (await fetch(`http://127.0.0.1:${p2}/api/zalo/status`)).json() as {
      status: { mode: string; browserLabel?: string | null };
    };
    assert.equal(statusJson.status.mode, 'fake');
  } finally {
    await app2.close();
  }

  // Confirm Windows/dev environment resolves a real browser
  const resolved = resolveBrowserLaunchOptions();
  assert.ok(resolved.browserLabel, 'Expected a local browser (Chromium/Edge/Chrome) to be detected');
});
