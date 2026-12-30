import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

export interface ResolvedBrowser {
  executablePath?: string;
  browserLabel: string | null;
}

function getSystemBrowserCandidates(): Array<{ path: string; label: string }> {
  const candidates: Array<{ path: string; label: string }> = [];

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? '';
    candidates.push(
      { path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', label: 'Microsoft Edge' },
      { path: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', label: 'Microsoft Edge' },
      ...(localAppData
        ? [{ path: path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), label: 'Microsoft Edge' }]
        : []),
      { path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', label: 'Google Chrome' },
      { path: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', label: 'Google Chrome' },
      ...(localAppData
        ? [{ path: path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'), label: 'Google Chrome' }]
        : []),
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      { path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', label: 'Microsoft Edge' },
      { path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', label: 'Google Chrome' },
    );
  } else {
    candidates.push(
      { path: '/usr/bin/microsoft-edge', label: 'Microsoft Edge' },
      { path: '/usr/bin/google-chrome', label: 'Google Chrome' },
      { path: '/usr/bin/chromium', label: 'Chromium' },
      { path: '/usr/bin/chromium-browser', label: 'Chromium' },
    );
  }

  return candidates;
}

/**
 * Resolves browser executable for Playwright.
 * Priority:
 * 1. PLAYWRIGHT_EXECUTABLE_PATH env override
 * 2. Playwright-bundled Chromium (when installed, preserving dev/test/Docker behavior)
 * 3. Pre-installed Microsoft Edge / Google Chrome on the user's machine (Desktop .exe mode)
 */
export function resolveBrowserLaunchOptions(): ResolvedBrowser {
  const override = process.env.PLAYWRIGHT_EXECUTABLE_PATH?.trim();
  if (override && fs.existsSync(override)) {
    const label = override.toLowerCase().includes('edge')
      ? 'Microsoft Edge'
      : override.toLowerCase().includes('chrome')
        ? 'Google Chrome'
        : 'Chromium';
    return { executablePath: override, browserLabel: label };
  }

  try {
    const bundledPath = chromium.executablePath();
    if (bundledPath && fs.existsSync(bundledPath)) {
      return { browserLabel: 'Chromium' };
    }
  } catch {
    // Fallback to system browser detection
  }

  for (const candidate of getSystemBrowserCandidates()) {
    if (fs.existsSync(candidate.path)) {
      return { executablePath: candidate.path, browserLabel: candidate.label };
    }
  }

  return { browserLabel: null };
}
