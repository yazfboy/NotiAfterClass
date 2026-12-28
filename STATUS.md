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

## 2. Stack và lệnh chạy
- Windows PowerShell 5.1, Node.js `v24.20.0`, npm `11.19.0`, `node:sqlite`, Playwright `1.66.1` (Chromium 161 / v1260).
- TypeScript full-stack (`type: module`, `NodeNext`), Express 5, Multer, ExcelJS, React + Vite.
- Local: `npm install`, `npx playwright install chromium`, `npm run build`, `npm test`, `npm start` (mặc định `ZALO_MODE=fake`).
- Docker: `cp .env.example .env` (đặt `ADMIN_PASSWORD` mạnh) → `docker compose up -d --build`.

## 3. Bản đồ file
- Lõi: `package.json`, `tsconfig*.json`, `shared/**`, `server/src/{app,index}.ts`, `server/src/core/*`, `web/index.html`, `web/vite.config.ts`, `web/src/{App,main}.tsx`, `web/src/core/*`.
- Modules: `server/src/modules/{excel,scheduler,templates,lessons,zalo}/**`, `web/src/features/{excel,queue,templates,zalo}/**`.
- Fixtures & Tests: `fixtures/sample-lessons.xlsx`, `tests/{core,excel,scheduler,zalo,e2e}/**` (7 file, 22 tests).
- Đóng gói & Tài liệu: `Dockerfile`, `docker-compose.yml`, `.dockerignore`, `.env.example`, `README.md`.

## 4. Quyết định kỹ thuật
- Bản chốt cuối đã xác minh: `FILE_COUNT=58`, `TREE_SHA256=e7b1a9f6b62e23d0c02461e493c7daffbb86bd7ab6dc4bdf069b7822eb16e6c9`.
- `node:sqlite` (`WAL`, `foreign_keys=ON`), đủ 6 bảng + `UNIQUE(class_id, lesson_date, slot_index)`.
- Auth single-admin (`scryptSync` + `timingSafeEqual`, cookie `HttpOnly; SameSite=Lax`), fail-fast mật khẩu yếu khi `NODE_ENV=production` + `ZALO_MODE=real`.
- Chống gửi trùng 2 lớp (single-flight lock + atomic claim SQLite) và khớp tên nhóm Zalo chính xác tuyệt đối (`0`/`>=2` nhóm bị chặn).

## 5. Mock, giới hạn và nợ còn lại
- `docker` CLI chưa cài trên máy Windows cục bộ nên chưa chạy `docker build`/`docker compose up` trực tiếp (đã kiểm tra tĩnh đầy đủ).
- `realZaloSender` chưa chạy với `chat.zalo.me` thật (tuân thủ quy tắc an toàn phát triển & QA).
- Lưu ý nhỏ `[NGOÀI AC]`: 1 console log `401` dự kiến khi trình duyệt kiểm tra `/api/auth/me` lúc chưa đăng nhập; volume lồng nhau `/data` & `/data/zalo-profile` hợp lệ trên Docker Engine (một số PaaS có thể ưu tiên tách đường dẫn riêng); `env_file: .env` bắt buộc tồn tại trước khi chạy Compose; `npm install` có cảnh báo audit cũ từ phụ thuộc con của `exceljs`.
