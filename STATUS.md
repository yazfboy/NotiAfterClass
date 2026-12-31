# STATUS — NotiAfterClass

## 1. Trạng thái phase và phiên thực
| Phase | Trạng thái | Phiên Coder | Phiên QA | Bằng chứng / Ghi chú |
|---|---|---|---|---|
| 1A | PASS AC | `ec69bb38-1d77-40ee-8e17-48b68048bced` (rev 1) | `8e89ff29-658c-4ce7-9488-00c840588ef2` (run 1) | Build OK, `5/5` tests, UI 8/8, 8 edge cases, `FILE_COUNT=38` |
| 1B (Gate) | PASS AC | `686d50bf-930e-4ca3-90d5-6d25cc8afaa9` (rev 1) | `e50db840-f56d-4002-8e38-519b75f305f3` (run 1) | Build OK, `7/7` tests, 6 edge cases, `FILE_COUNT=42` |
| 2A | PASS AC | `d94caa41-e61a-4ea6-91e4-e21184ee84e8` (rev 1) | `99ba79ed-bfdd-4dda-82a8-c368dd968fc3` (run 1) | `4/4` tests, UI/restart OK, 7 edge cases, `1B` E2E OK |
| 2B | PASS AC | `5a0af21b-7496-49ad-986a-3e0e04af8c58` (rev 1) | `79b6f2ec-57ed-4a18-b285-c4a91d5a384a` (run 1) | `5/5` tests, UI OK, 8 edge cases, `1B` E2E OK |
| 2C | PASS AC | `3f1cd568-9bca-4d85-90e5-2ff931f35b3e` (rev 1) | `886bd9df-f7fc-4c37-aa16-c9617dc26163` (run 1) | `5/5` tests, QR persist OK, 8 edge cases, `1B` E2E OK |
| 3 | PASS AC | `690a81c7-c6cd-40d5-b803-29862fb1d2e6` (rev 1) | `10a7d63a-8493-41d6-811f-cfefb54025d5` (run 1) | Build OK, `22/22` tests, 40/40 auth 401, responsive OK |
| Final QA | PASS AC | - | `317b1a96-4ff4-441c-9bfa-916d8c067626` (run 1) | Build OK, `22/22` tests, 23/23 smoke, 5/5 edge cases |
| Desktop + Cleanup + Dry-run (`d33db19`..`cbeaebb`) | Đã commit trên `main` | - | - | Electron `.exe`, tab `Hôm nay`, `Dọn dẹp / Reset`, banner `dry-run` + mở lại gửi thật, multi-line paste Zalo |
| Audit Ops/Desktop/Docs (`list.md`) | Đang hoàn thiện | `nac-ecc-ops-docs` | Chờ QA | `FIX-06`, `FIX-07`, `FIX-13`, `FIX-23` (desktop), `FIX-24`, `UPG-05` |

## 2. Stack và lệnh chạy
- Windows PowerShell 5.1, Node.js `v24.20.0`, npm `11.19.0`, `node:sqlite` (`engines.node: >=22.13.0`).
- Phiên bản theo `package.json` (và bản giải quyết trong `package-lock.json`):
  - `exceljs`: `^4.4.0` (`4.4.0`), `express`: `^5.1.0` (`5.3.0`), `multer`: `^2.0.0` (`2.5.0`), `playwright`: `^1.56.0` (`1.66.1`).
  - `devDependencies`: `electron`: `^45.8.2` (`45.8.2`), `electron-builder`: `^26.18.0` (`26.18.0`), `react` / `react-dom`: `^19.1.0` (`19.3.1`), `tsx`: `^4.20.0`, `typescript`: `^5.8.3` (`5.9.3`), `vite`: `^6.3.5` (`6.4.6`).
- TypeScript full-stack (`type: module`, `NodeNext`), Express 5, Multer 2, ExcelJS, React 19 + Vite 6, Electron 45 + electron-builder 26.
- Local web/server: `npm install`, `npx playwright install chromium`, `npm run build`, `npm test`, `npm start` (mặc định cổng `3001`, `ZALO_MODE=fake`; nạp `.env` bằng `node --env-file=.env dist/server/src/index.js`).
- Desktop Windows: `npm run build:desktop`, `npm run desktop:start`, `npm run dist:win` (xuất `release/`).
- Docker: `cp .env.example .env` (đặt `ADMIN_PASSWORD` >= 12 ký tự) → `docker compose up -d --build` (cổng `3000`, bind `127.0.0.1`).

## 3. Bản đồ file
- Lõi & cấu hình: `package.json`, `tsconfig*.json`, `shared/**`, `server/src/{app,index}.ts`, `server/src/core/{auth,classes,config,context,db,errors,logger,maintenance}.ts`, `web/index.html`, `web/vite.config.ts`, `web/src/{App,main}.tsx`, `web/src/core/{api,ClassesView,ConfirmModal,DataManagerModal,desktopBridge,styles}.*`.
- Modules: `server/src/modules/{excel,scheduler,templates,lessons,zalo}/**` (gồm `browserLauncher.ts`, `utils.ts`, `realZaloSender.ts`, `fakeZaloSender.ts`), `web/src/features/{today,excel,queue,templates,zalo}/**`.
- Desktop Electron: `desktop/{main.ts,preload.cjs,generate-icon.mjs}`, `desktop/assets/{icon.ico,icon.png,tray.png}`, `electron-builder.yml`, `tsconfig.desktop.json`.
- Fixtures & Tests: `fixtures/sample-lessons.xlsx` (chỉ phục vụ test), `tests/{core,excel,scheduler,zalo,e2e}/**` (9 file `.test.ts`).
- Ops, CI & Tài liệu: `Dockerfile`, `docker-compose.yml`, `.dockerignore`, `.env.example`, `.github/workflows/ci.yml`, `README.md`, `STATUS.md`.

## 4. Quyết định kỹ thuật
- Mốc lịch sử trước đó (`3cf307b` / Final QA ban đầu): `FILE_COUNT=58`, `TREE_SHA256=e7b1a9f6b62e23d0c02461e493c7daffbb86bd7ab6dc4bdf069b7822eb16e6c9`. Repo hiện đã tiến lên `main` @ `cbeaebb` (bổ sung desktop Electron, tab `Hôm nay`, `Dọn dẹp / Reset`, banner `dry-run` + mở lại gửi thật, và multi-line paste Zalo).
- `node:sqlite` (`WAL`, `foreign_keys=ON`), đủ 6 bảng + `UNIQUE(class_id, lesson_date, slot_index)`.
- Auth single-admin (`scrypt` + `timingSafeEqual`, cookie `HttpOnly; SameSite=Lax`), fail-fast mật khẩu yếu (< 12 ký tự, mặc định hoặc bắt đầu bằng `CHANGE_ME*`) cho mọi `NODE_ENV=production` (bất kể `ZALO_MODE`) hoặc khi `REQUIRE_STRONG_ADMIN_PASSWORD=true`.
- Desktop Electron (`FIX-06`, `FIX-07`, `FIX-23`): `shell.openExternal` chỉ cho phép `http:`/`https:`, chặn `will-navigate` khác origin, kiểm tra `assertTrustedIpcSender` cho toàn bộ `ipcMain.handle`, allowlist file Excel đã chọn (`allowed-excel.json`) + giới hạn `10 MB` + đọc bất đồng bộ `fs.promises`, tách `closingBackend` với timeout 10 giây trong `before-quit`, báo balloon lỗi khi Tray tick thất bại, hỗ trợ `console-message` details object của Electron 45 và làm mới menu Tray khi đổi auto-start.
- Docker & CI (`FIX-13`, `FIX-24`, `UPG-05`): runner chạy user non-root `app` (`uid 1001`), `CMD ["node", "dist/server/src/index.js"]`, `PLAYWRIGHT_BROWSERS_PATH=/ms-playwright` cấp quyền đọc chung, 1 volume duy nhất `notiafterclass_data:/data`, bind `127.0.0.1:${PORT:-3000}:3000`, `init: true`, `stop_grace_period: 30s`, `no-new-privileges`, `mem_limit: 2g`, `pids_limit: 512`, log rotation; loại `fixtures/**` khỏi runner Docker & `electron-builder.yml`; chuyển `react`/`react-dom` sang `devDependencies`; thêm `.github/workflows/ci.yml`.
- Chống gửi trùng 2 lớp (single-flight lock + atomic claim SQLite) và khớp tên nhóm Zalo chính xác tuyệt đối (`0`/`>=2` nhóm bị chặn).

## 5. Mock, giới hạn và nợ còn lại
- `docker` CLI chưa cài trên máy Windows cục bộ nên chưa chạy `docker build`/`docker compose up` trực tiếp (đã kiểm tra tĩnh đầy đủ).
- `.github/workflows/ci.yml` mới thêm, chưa chạy thực tế trên GitHub Actions.
- `realZaloSender` chưa chạy với `chat.zalo.me` thật (tuân thủ quy tắc an toàn phát triển & QA).
- Lưu ý nhỏ `[NGOÀI AC]`: `env_file: .env` bắt buộc tồn tại trước khi chạy Docker Compose; `npm audit --omit=dev` còn cảnh báo cũ từ phụ thuộc con của `exceljs` (đã đánh dấu `continue-on-error: true` trong CI); khi chạy trên Linux bằng bind mount thay cho named volume, cần `chown 1001:1001 ./data`.
