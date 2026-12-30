import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { AppConfig } from './config.js';
import { HttpError } from './errors.js';

export const SESSION_COOKIE_NAME = 'nac_session';

interface SessionEntry {
  username: string;
  expiresAt: number;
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
  }

  verifyCredentials(username: string, password: string): boolean {
    const candidateUserDigest = hashValue(username);
    const candidatePassHash = crypto.scryptSync(password, this.passwordSalt, 64);
    const userOk = crypto.timingSafeEqual(candidateUserDigest, this.usernameDigest);
    const passOk = crypto.timingSafeEqual(candidatePassHash, this.passwordHash);
    return userOk && passOk;
  }

  createSession(username: string): string {
    this.pruneExpired();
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
  return (req: Request, res: Response): void => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = typeof body.username === 'string' ? body.username : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!username || !password) {
      throw new HttpError(401, 'Tên đăng nhập hoặc mật khẩu không đúng.', 'INVALID_CREDENTIALS');
    }

    if (!authService.verifyCredentials(username, password)) {
      throw new HttpError(401, 'Tên đăng nhập hoặc mật khẩu không đúng.', 'INVALID_CREDENTIALS');
    }

    const token = authService.createSession(username);
    authService.setSessionCookie(res, token);
    res.status(200).json({ user: { username } });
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
