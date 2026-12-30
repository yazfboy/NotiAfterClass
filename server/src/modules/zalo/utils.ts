import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from 'playwright';

export function normalizeText(value: string): string {
  return value.replace(/\r\n/g, '\n').trim();
}

/**
 * Normalizes a Zalo group name for strict visual matching:
 * - Unicode NFC normalization (so Vietnamese composed & decomposed forms match)
 * - Strips zero-width/invisible formatting characters (ZWSP, ZWNJ, ZWJ, BOM, WJ)
 * - Replaces NBSP / special spaces with normal ASCII spaces and collapses runs
 * - Preserves case sensitivity and full-string equality (never partial-matches)
 */
export function normalizeGroupName(value: string): string {
  return value
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF\u2060]/g, '')
    .replace(/[\s\u00A0]+/g, ' ')
    .trim();
}

export function sanitizeScreenshotFilename(rawPath: string | null | undefined): string | null {
  if (!rawPath) return null;
  const base = path.basename(rawPath).trim();
  if (!base || !isValidScreenshotFilename(base)) return null;
  return base;
}

export function isValidScreenshotFilename(filename: string): boolean {
  if (!filename || filename.length > 200) return false;
  if (filename.includes('..') || filename.includes('/') || filename.includes('\\') || filename.includes('\0')) {
    return false;
  }
  if (path.basename(filename) !== filename) return false;
  return /^[A-Za-z0-9._-]+\.png$/i.test(filename);
}

export async function saveErrorScreenshot(
  page: Page | null,
  screenshotsDir: string,
  prefix: string,
): Promise<string | null> {
  if (!page) return null;
  try {
    fs.mkdirSync(screenshotsDir, { recursive: true });
    const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, '-');
    const filename = `${safePrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
    const filePath = path.join(screenshotsDir, filename);
    await page.screenshot({ path: filePath, fullPage: true });
    return filePath;
  } catch {
    return null;
  }
}

export async function captureLocatorPngDataUrl(locator: Locator): Promise<string> {
  const buffer = await locator.screenshot({ type: 'png' });
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

export interface AsyncMutex {
  runExclusive<T>(fn: () => Promise<T>): Promise<T>;
}

export function createAsyncMutex(): AsyncMutex {
  let chain: Promise<void> = Promise.resolve();

  return {
    async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
      let release!: () => void;
      const next = new Promise<void>((resolve) => {
        release = resolve;
      });
      const prev = chain;
      chain = prev.then(() => next, () => next);
      await prev;
      try {
        return await fn();
      } finally {
        release();
      }
    },
  };
}
