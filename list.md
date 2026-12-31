# NotiAfterClass — Full Audit & Upgrade List (`list.md`)

- **Repository:** `https://github.com/yazfboy/NotiAfterClass` (`main` @ `cbeaebb`)
- **Initial Critic Score:** **54/100** (Subagent: `nac-strict-critic` — `6f60a03c-46b8-472f-ab1d-f776744ebf3c`)
- **Final Independent QA Verdict:** **29/29 PASS** (`nac-ecc-qa` — `bfe25827-d612-434f-b133-9d0f27d2028f`) | `npm run build:desktop` exit `0` | `npm test` **41/41 PASS** (0 fail, 0 skipped) | Secret scan: 0 matches.
- **Note:** Changes are verified locally only — no `git commit` or `git push` performed yet; `docker build`, GitHub Actions CI, and live `chat.zalo.me` sending were not executed locally.
- **Scope:** Full-repo security, reliability, concurrency, Electron desktop, Docker/ops, React/WCAG 2.2 AA a11y, docs & test audit.
- **Safety Rules:** Never commit/push without user instruction. Never connect/send to real Zalo (`chat.zalo.me`) — use `fake`, `dry-run`, or local `127.0.0.1:0` mocks only. Keep all existing nav tab labels (`Hôm nay`, `Hàng đợi`, `Nhập Excel`, `Lớp học`, `Template`, `Kết nối Zalo & Nhật ký`) and `data-testid`s intact. Keep `DELETE /api/classes/:id` returning `409 CLASS_HAS_LESSONS` when lessons exist and `force=true` is not passed.

## Summary Table

| ID | Severity | Owner | ECC Skills | Summary | Status |
|---|---|---|---|---|---|
| `FIX-01` | P0 | backend | `security-review`, `backend-patterns` | Strengthen production password gate (block `CHANGE_ME*`, enforce >=12 chars, guard `PUT /api/zalo/mode` for `real`/`fake`) | PASS |
| `FIX-02` | P0 | backend | `security-review`, `backend-patterns` | Async `scrypt`, username/password length caps, login rate limiting (429), 16kb login JSON limit, bounded session Map | PASS |
| `FIX-03` | P0 | backend | `security-review` | HTTP security headers (CSP, nosniff, DENY, Referrer-Policy, Permissions-Policy, HSTS), CSRF Origin/`Sec-Fetch-Site` check, `desktopMode` loopback + Host allowlist | PASS |
| `FIX-04` | P0 | backend | `error-handling`, `backend-patterns` | Fail-closed active chat header verification & real post-send delivery verification in `RealZaloSender` | PASS |
| `FIX-05` | P0 | backend | `error-handling`, `backend-patterns` | Startup recovery for stuck `'sending'` lessons (`recoverStuckSendingLessons` -> `'failed'`) | PASS |
| `FIX-06` | P1 | ops-docs | `security-review`, `production-audit` | Harden Electron `desktop/main.ts`: `shell.openExternal` allowlist, `will-navigate` guard, IPC sender check, Excel read allowlist + 10MB cap + async read | PASS |
| `FIX-07` | P1 | ops-docs | `error-handling`, `production-audit` | Fix Electron Tray quit `before-quit` async shutdown race & Tray tick error balloon handling | PASS |
| `FIX-08` | P1 | backend | `backend-patterns`, `error-handling` | `scheduler.stop()` awaits active `runTick()` with stopping flag; HTTP server shutdown uses `closeIdleConnections()` + timeout | PASS |
| `FIX-09` | P1 | backend | `backend-patterns`, `error-handling` | Coordinate in-flight sends/`test-send`/`getQrCode` with `PUT /api/zalo/mode` and `POST /api/system/reset` (`409 SEND_IN_PROGRESS`); capture `runMode` before await | PASS |
| `FIX-10` | P1 | backend | `security-review`, `backend-patterns` | Fix `RealZaloSender` login window hijacking, remove `friend-item-` & bare `contenteditable` fallbacks, Linux-only `--no-sandbox`, native UA, wait for search results | PASS |
| `FIX-11` | P1 | backend | `security-review`, `error-handling` | Excel upload hardening: ZIP magic bytes (`PK\x03\x04`), multer limits, sparse `eachRow` + sheet/row/col caps, reject pre-1970 time-only dates | PASS |
| `FIX-12` | P1 | backend + frontend | `backend-patterns`, `error-handling` | Fix `getSystemSummary` custom template count / `DataManagerModal` reset warning copy & keep `zalo_mode` consistent if profile wipe fails | PASS |
| `FIX-13` | P1 | ops-docs | `deployment-patterns`, `production-audit` | Harden `Dockerfile` (non-root user, direct `node` CMD) & `docker-compose.yml` (`127.0.0.1` bind, `init: true`, `stop_grace_period`, `no-new-privileges`, limits, log rotation) | PASS |
| `FIX-14` | P1 | frontend | `frontend-patterns`, `error-handling` | `TodayFeature`: display/copy `custom_message || rendered_message`, fix "Quá hạn / Cần xem" filter (`attention`), wrap desktop IPC calls in `try/catch` | PASS |
| `FIX-15` | P1 | frontend | `frontend-patterns`, `error-handling` | Add React `ErrorBoundary` wrapping app and each tab view with Vietnamese fallback & recovery buttons | PASS |
| `FIX-16` | P1 | backend + frontend | `security-review`, `backend-patterns` | Add max lengths on `test-send` & `PATCH /api/lessons/:id`, restrict `/retry` to `failed`/`overdue`, require `?confirm=true` on `DELETE /api/classes` | PASS |
| `FIX-17` | P2 | backend | `backend-patterns`, `error-handling` | Template fixes: strict boolean `is_active`, transactional create/update/delete, nested `{{#if}}` support, preserve unknown `{tokens}`, block/re-seed last global template | PASS |
| `FIX-18` | P2 | backend | `backend-patterns`, `error-handling` | Strict calendar date validation, fail-fast `ZALO_MODE` typo check, ignore empty `PORT=""`, shared `runInTransaction` helper (`BEGIN IMMEDIATE` + safe rollback) | PASS |
| `FIX-19` | P2 | backend + frontend | `backend-patterns`, `frontend-patterns` | Handle Excel `{ error }` formula cells, expose & display `existing_status`/`next_status`/`has_custom_message` in preview table | PASS |
| `FIX-20` | P2 | backend | `backend-patterns` | `POST /api/lessons/:id/reopen-dry-run`: reopen to `'pending_approval'` if `require_approval` or past-due so scheduler never auto-sends unreviewed | PASS |
| `FIX-21` | P2 | frontend | `frontend-a11y`, `accessibility-engineering` | Shared `useModalFocus` hook (focus trap + restore) on all 3 modals, `useId()` in `ConfirmModal`, single `aria-modal` in `DataManagerModal`, `Escape` on screenshot modal | PASS |
| `FIX-22` | P2 | frontend | `frontend-a11y`, `accessibility-engineering` | WCAG 2.2 AA polish: `role="group"` + `aria-pressed` filter pills, single `<h1>` per tab, live regions (`role="alert"`/`status`), `<fieldset>`/`<legend>`, `:focus-visible`, `prefers-reduced-motion`, mobile `.mode-pill`, `overflow-wrap: anywhere`, tap targets | PASS |
| `FIX-23` | P2 | frontend + ops-docs | `frontend-patterns`, `production-audit` | Sequential QR polling + `logsReqIdRef`, preserve Excel `selectedSheets` & allow empty draft `headerRow`, `downloadTemplate` 401 notify, Today `6 / N` hint, Electron `console-message` details object & tray auto-start menu refresh | PASS |
| `FIX-24` | P2 | ops-docs | `deployment-patterns`, `documentation-and-adrs` | Update `.dockerignore` (exclude `release/`, `desktop/`, `electron-builder.yml`, `tsconfig.desktop.json`), align `.env.example` / `README.md` (`--env-file`, port `3000` vs `3001`, 12-char password), update `STATUS.md` | PASS |
| `UPG-01` | UPG | backend | `backend-patterns`, `production-audit` | DB healthcheck (`SELECT 1` -> `503` on fail), `PRAGMA synchronous = NORMAL;`, optional daily screenshot/log retention cleanup | PASS |
| `UPG-02` | UPG | backend | `backend-patterns` | Scheduler short-circuit on `NOT_LOGGED_IN` / `BROWSER_ERROR` within same tick + non-blocking 2s initial tick after startup | PASS |
| `UPG-03` | UPG | backend + frontend | `backend-patterns`, `frontend-patterns` | Move pure `renderLessonMessage` into `shared/src/templateRenderer.ts` shared by server & web; consolidate runtime env vars into `resolveConfig()` | PASS |
| `UPG-04` | UPG | backend + frontend | `backend-patterns`, `frontend-patterns` | `AbortController` request timeouts in `apiFetch` (30s default, 45s QR/upload) + `offset`/`hasMore` pagination on `GET /api/zalo/logs` | PASS |
| `UPG-05` | UPG | ops-docs | `deployment-patterns` | Move `react`/`react-dom` to `devDependencies`, remove unused runtime `fixtures/**` from Docker/electron-builder, add `.github/workflows/ci.yml` | PASS |

---

## Detailed Acceptance Criteria & File Scopes

### Disjoint Write Ownership
- **`nac-ecc-backend`** (`server/src/**/*`, `shared/src/**/*`): `FIX-01`, `FIX-02`, `FIX-03`, `FIX-04`, `FIX-05`, `FIX-08`, `FIX-09`, `FIX-10`, `FIX-11`, `FIX-12` (backend), `FIX-16` (backend), `FIX-17`, `FIX-18`, `FIX-19` (backend), `FIX-20`, `UPG-01`, `UPG-02`, `UPG-03` (`shared/src/templateRenderer.ts` + `config.ts`), `UPG-04` (backend).
- **`nac-ecc-frontend`** (`web/**/*`): `FIX-12` (copy), `FIX-14`, `FIX-15`, `FIX-16` (`classesApi.removeAll` `?confirm=true`), `FIX-19` (preview badges), `FIX-21`, `FIX-22`, `FIX-23` (web), `UPG-03` (wire `TemplatesFeature` to shared renderer after backend confirms), `UPG-04` (client timeout).
- **`nac-ecc-ops-docs`** (`desktop/**/*`, `Dockerfile`, `docker-compose.yml`, `.env.example`, `.dockerignore`, `electron-builder.yml`, `package.json`, `.github/workflows/ci.yml`, `README.md`, `STATUS.md`): `FIX-06`, `FIX-07`, `FIX-13`, `FIX-23` (`desktop/main.ts` `console-message` + tray auto-start refresh), `FIX-24`, `UPG-05`.
- **`nac-ecc-tester`** (`tests/**/*`): Full unit, API, security, reliability, concurrency, Excel DoS/validation, Electron config/logic, a11y & Playwright E2E regression tests covering every item above (using `port: 0`, temp dirs, `fake`/`dry-run`/local mock only).
- **`nac-ecc-qa`** (read-only code inspection + build/test execution): Independent item-by-item `PASS`/`FAIL` verification with exact file/line & test evidence.

## Execution Notes
- `FIX-01..05` (P0) are top priority and must all be thoroughly tested.
- `FIX-03` CSRF check MUST allow requests without `Origin` or `Sec-Fetch-Site` so existing Node `fetch`/curl/Electron calls keep working.
- `FIX-16` `DELETE /api/classes?confirm=true` — backend + frontend + tests must align simultaneously.
- All tests run strictly offline/local (`ZALO_MODE=fake`/`dry-run` or ephemeral `127.0.0.1:0` mocks).
