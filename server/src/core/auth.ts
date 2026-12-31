import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { AppConfig } from './config.js';
import { HttpError } from './errors.js';

export const SESSION_COOKIE_NAME = 'nac_session';
export const MAX_USERNAME_LENGTH = 128;
export const MAX_PASSWORD_LENGTH = 256;
export const MAX_SESSIONS = 100;
export const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_MAX_FAILURES_PER_IP = 10;
export const LOGIN_MAX_FAILURES_GLOBAL = 100;

const scryptAsync = promisify(crypto.scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

interface SessionEntry {
  username: string;
  expiresAt: number;
}

class LoginRateLimiter {
  private readonly ipFailures = new Map<string, number[]>();
  private globalFailures: number[] = [];
  private readonly cleanupTimer: NodeJS.Timeout;
  private readonly now: () => Date;

  constructor(now: () => Date) {
    this.now = now;
    this.cleanupTimer = setInterval(() => this.prune(), 5 * 60 * 1000);
    if (typeof this.cleanupTimer.unref === 'function') {
      this.cleanupTimer.unref();
    }
  }

  check(ip: string): { allowed: boolean; retryAfterSec: number } {
    const nowMs = this.now().getTime();
    const cutoff = nowMs - LOGIN_RATE_WINDOW_MS;

    const ipList = (this.ipFailures.get(ip) ?? []).filter((ts) => ts > cutoff);
    if (ipList.length === 0) {
      this.ipFailures.delete(ip);
    } else {
      this.ipFailures.set(ip, ipList);
    }
    if (ipList.length >= LOGIN_MAX_FAILURES_PER_IP) {
      const oldest = ipList[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + LOGIN_RATE_WINDOW_MS - nowMs) / 1000));
      return { allowed: false, retryAfterSec };
    }

    this.globalFailures = this.globalFailures.filter((ts) => ts > cutoff);
    if (this.globalFailures.length >= LOGIN_MAX_FAILURES_GLOBAL) {
      const oldest = this.globalFailures[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + LOGIN_RATE_WINDOW_MS - nowMs) / 1000));
      return { allowed: false, retryAfterSec };
    }

    return { allowed: true, retryAfterSec: 0 };
  }

  recordFailure(ip: string): void {
    const nowMs = this.now().getTime();
    const cutoff = nowMs - LOGIN_RATE_WINDOW_MS;

    const existing = (this.ipFailures.get(ip) ?? []).filter((ts) => ts > cutoff);
    existing.push(nowMs);
    if (!this.ipFailures.has(ip) && this.ipFailures.size >= 10_000) {
      const oldestKey = this.ipFailures.keys().next().value;
      if (oldestKey !== undefined) {
        this.ipFailures.delete(oldestKey);
      }
    }
    this.ipFailures.set(ip, existing);

    this.globalFailures = this.globalFailures.filter((ts) => ts > cutoff);
    this.globalFailures.push(nowMs);
  }

  recordSuccess(ip: string): void {
    this.ipFailures.delete(ip);
  }

  private prune(): void {
    const cutoff = this.now().getTime() - LOGIN_RATE_WINDOW_MS;
    for (const [ip, timestamps] of this.ipFailures.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        this.ipFailures.delete(ip);
      } else {
        this.ipFailures.set(ip, fresh);
      }
    }
    this.globalFailures = this.globalFailures.filter((ts) => ts > cutoff);
  }
}

declare global {
  namespace Express {
    interface Request {
      authUser?: { username: string };
      sessionToken?: string;
    }
  }
}

function hashValue(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const rawVal = pair.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

export class AuthService {
  private readonly usernameDigest: Buffer;
  private readonly passwordSalt: Buffer;
  private readonly passwordHash: Buffer;
  private readonly cookieSecure: boolean;
  private readonly sessionTtlMs: number;
  private readonly desktopMode: boolean;
  private readonly defaultUsername: string;
  private readonly now: () => Date;
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly rateLimiter: LoginRateLimiter;

  constructor(
    config: Pick<AppConfig, 'adminUsername' | 'adminPassword' | 'cookieSecure' | 'sessionTtlMs' | 'desktopMode'>,
    now: () => Date,
  ) {
    this.usernameDigest = hashValue(config.adminUsername);
    this.passwordSalt = crypto.randomBytes(16);
    this.passwordHash = crypto.scryptSync(config.adminPassword, this.passwordSalt, 64);
    this.cookieSecure = config.cookieSecure;
    this.sessionTtlMs = config.sessionTtlMs;
    this.desktopMode = config.desktopMode;
    this.defaultUsername = config.adminUsername;
    this.now = now;
    this.rateLimiter = new LoginRateLimiter(now);
  }

  checkLoginRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
    return this.rateLimiter.check(ip);
  }

  recordLoginFailure(ip: string): void {
    this.rateLimiter.recordFailure(ip);
  }

  recordLoginSuccess(ip: string): void {
    this.rateLimiter.recordSuccess(ip);
  }

  async verifyCredentials(username: string, password: string): Promise<boolean> {
    if (
      !username ||
      !password ||
      username.length > MAX_USERNAME_LENGTH ||
      password.length > MAX_PASSWORD_LENGTH
    ) {
      return false;
    }
    const candidateUserDigest = hashValue(username);
    const candidatePassHash = await scryptAsync(password, this.passwordSalt, 64);
    const userOk = crypto.timingSafeEqual(candidateUserDigest, this.usernameDigest);
    const passOk = crypto.timingSafeEqual(candidatePassHash, this.passwordHash);
    return userOk && passOk;
  }

  createSession(username: string): string {
    this.pruneExpired();
    while (this.sessions.size >= MAX_SESSIONS) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey === undefined) break;
      this.sessions.delete(oldestKey);
    }
    const token = crypto.randomBytes(32).toString('base64url');
    this.sessions.set(token, {
      username,
      expiresAt: this.now().getTime() + this.sessionTtlMs,
    });
    return token;
  }

  getSession(token: string | undefined): SessionEntry | null {
    if (!token) return null;
    const entry = this.sessions.get(token);
    if (!entry) return null;
    if (entry.expiresAt <= this.now().getTime()) {
      this.sessions.delete(token);
      return null;
    }
    return entry;
  }

  revokeSession(token: string | undefined): void {
    if (token) {
      this.sessions.delete(token);
    }
  }

  setSessionCookie(res: Response, token: string): void {
    const maxAgeSec = Math.max(1, Math.floor(this.sessionTtlMs / 1000));
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      `Max-Age=${maxAgeSec}`,
    ];
    if (this.cookieSecure) {
      parts.push('Secure');
    }
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  clearSessionCookie(res: Response): void {
    const parts = [
      `${SESSION_COOKIE_NAME}=`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      'Max-Age=0',
      'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    ];
    if (this.cookieSecure) {
      parts.push('Secure');
    }
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  requireAuth = (req: Request, _res: Response, next: NextFunction): void => {
    if (this.desktopMode) {
      const addr = req.socket?.remoteAddress ?? '';
      if (addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1') {
        req.authUser = { username: this.defaultUsername };
        next();
        return;
      }
    }
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    const session = this.getSession(token);
    if (!session) {
      next(new HttpError(401, 'Vui lòng đăng nhập để tiếp tục.', 'UNAUTHORIZED'));
      return;
    }
    req.authUser = { username: session.username };
    req.sessionToken = token;
    next();
  };

  private pruneExpired(): void {
    const nowMs = this.now().getTime();
    for (const [token, entry] of this.sessions.entries()) {
      if (entry.expiresAt <= nowMs) {
        this.sessions.delete(token);
      }
    }
  }
}

export function createLoginHandler(authService: AuthService) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ip = req.ip || req.socket?.remoteAddress || 'unknown';
      const limitStatus = authService.checkLoginRateLimit(ip);
      if (!limitStatus.allowed) {
        res.setHeader('Retry-After', String(limitStatus.retryAfterSec));
        throw new HttpError(
          429,
          'Bạn đã thử đăng nhập sai quá nhiều lần. Vui lòng thử lại sau.',
          'RATE_LIMITED',
        );
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const username = typeof body.username === 'string' ? body.username : '';
      const password = typeof body.password === 'string' ? body.password : '';

      if (
        !username ||
        !password ||
        username.length > MAX_USERNAME_LENGTH ||
        password.length > MAX_PASSWORD_LENGTH
      ) {
        authService.recordLoginFailure(ip);
        throw new HttpError(401, 'Tên đăng nhập hoặc mật khẩu không đúng.', 'INVALID_CREDENTIALS');
      }

      const valid = await authService.verifyCredentials(username, password);
      if (!valid) {
        authService.recordLoginFailure(ip);
        throw new HttpError(401, 'Tên đăng nhập hoặc mật khẩu không đúng.', 'INVALID_CREDENTIALS');
      }

      authService.recordLoginSuccess(ip);
      const token = authService.createSession(username);
      authService.setSessionCookie(res, token);
      res.status(200).json({ user: { username } });
    } catch (err) {
      next(err);
    }
  };
}

export function createProtectedAuthRouter(authService: AuthService): Router {
  const router = Router();

  router.get('/me', (req: Request, res: Response) => {
    res.status(200).json({ user: req.authUser });
  });

  router.post('/logout', (req: Request, res: Response) => {
    authService.revokeSession(req.sessionToken);
    authService.clearSessionCookie(res);
    res.status(200).json({ ok: true });
  });

  return router;
}
