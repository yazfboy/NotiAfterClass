# NotiAfterClass

Ứng dụng Web tự động tổng hợp và gửi thông báo sau buổi học từ file Excel (`.xlsx`) vào đúng nhóm Zalo của từng lớp bằng Playwright.

## Bản Demo trực tuyến (GitHub Pages)

- **Live Demo:** https://yazfboy.github.io/NotiAfterClass/
- **Tài khoản Demo:** `admin` / `admin123` (có nút **Đăng nhập nhanh (Demo)**).
- GitHub Pages chỉ phục vụ ứng dụng web tĩnh, nên bản online chạy ở chế độ **Demo tương tác trên trình duyệt** (`VITE_STATIC_DEMO=true`): dữ liệu lưu trong `localStorage`, đọc `.xlsx` thật ngay trên trình duyệt và mô phỏng gửi Zalo / quét QR (không kết nối Zalo thật).
- Để chạy đầy đủ **Node.js + SQLite + Scheduler nền + Playwright điều khiển Zalo Web thật**, hãy chạy local hoặc triển khai Docker theo hướng dẫn bên dưới.

## Tính năng chính

- **Quản trị an toàn (single-admin):** Bảo vệ toàn bộ Web & API bằng phiên đăng nhập `HttpOnly` cookie (`SameSite=Lax`).
- **Quản lý lớp học & ánh xạ nhóm Zalo:** Khai báo tên lớp, tên nhóm Zalo chính xác tuyệt đối, giờ kết thúc mặc định, khoảng chờ (`grace_minutes`, mặc định `15` phút) và công tắc **Chờ duyệt tay**.
- **Nhập Excel linh hoạt:**
  - Tải file mẫu chuẩn `.xlsx` ngay trên Web.
  - Hỗ trợ cả **1 sheet chung** (có cột Lớp) và **nhiều sheet** (tên sheet = tên lớp).
  - Tùy chỉnh dòng tiêu đề, map tên cột và lưu/dùng lại preset.
  - Xem trước (preview) dòng mới, cập nhật, bỏ qua (`sent`) và lỗi chi tiết trước khi ghi DB.
- **Template có điều kiện:** Mẫu chung và mẫu riêng từng lớp; hỗ trợ `{{#if homework}}...{{/if}}`, `{{#if notes}}...{{/if}}` tự ẩn mục trống và live preview.
- **Scheduler theo giờ Việt Nam (`Asia/Ho_Chi_Minh`):**
  - Tự động gửi sau `end_time + grace_minutes` hoặc chuyển `pending_approval` nếu lớp bật duyệt tay.
  - Buổi quá hạn vượt `OVERDUE_THRESHOLD_MINUTES` (mặc định `120` phút) chuyển `overdue`, **không tự gửi lúc nửa đêm**.
  - Sửa tay nội dung/bài tập/lời dặn/giờ gửi, Hoãn, Tiếp tục, Hủy, Duyệt gửi, Gửi ngay, Gửi lại và Copy dự phòng.
  - Chống gửi trùng 2 lớp (khóa nguyên tử SQLite + single-flight lock).
- **Kết nối Zalo Web & Nhật ký gửi:**
  - 3 chế độ: `fake` (Fake Zalo Web local để kiểm thử), `dry-run` (mô phỏng ghi log không mở trình duyệt thật), `real` (`chat.zalo.me` với persistent Chromium profile).
  - Quét QR từ xa ngay trên giao diện Web (có bảo vệ đăng nhập).
  - Khớp tên nhóm **chính xác tuyệt đối** (`0` nhóm → `GROUP_NOT_FOUND`, `>=2` nhóm → `AMBIGUOUS_GROUP`), tự lưu ảnh chụp màn hình lỗi.
  - Gửi thử vào nhóm Test (không sửa bảng `lessons`) và xem nhật ký `send_logs` lọc theo lớp/trạng thái/loại/chế độ.

## Yêu cầu môi trường (chạy local)

- Node.js `>= 22.13.0` (khuyến nghị Node.js `24.x`, sử dụng `node:sqlite` tích hợp sẵn).
- npm `>= 10`.
- Chromium cài qua Playwright (`npx playwright install chromium`).

## Cài đặt & chạy local

```bash
npm install
npx playwright install chromium
npm run build
npm start
```

Mặc định server chạy chế độ an toàn `ZALO_MODE=fake` tại `http://127.0.0.1:3001` (tùy biến qua biến môi trường `PORT`).

- Tài khoản mặc định khi chạy dev/test: `admin` / `admin123` (bắt buộc đổi khi chạy online!).
- Chạy kiểm thử toàn bộ unit + integration + E2E Playwright thật (với Fake Zalo Web):

```bash
npm test
```

## Triển khai online bằng Docker

### Lựa chọn base image

`Dockerfile` sử dụng `node:24-bookworm-slim` (multi-stage) kèm `tzdata` và chạy `npx playwright install --with-deps chromium` theo đúng phiên bản `playwright` đã khóa trong `package-lock.json` (`1.66.1`). Cách này đảm bảo đồng thời:
1. Có sẵn **Node.js 24** tương thích gốc với `node:sqlite`.
2. Phiên bản Chromium khớp tuyệt đối với thư viện Playwright của dự án (tránh lệch tag `mcr.microsoft.com/playwright`).

### Các bước chạy

1. Tạo file môi trường `.env` từ mẫu:

   ```bash
   cp .env.example .env
   ```

2. Sửa `.env`:
   - Đặt `ADMIN_USERNAME` và `ADMIN_PASSWORD` **mạnh** (tối thiểu 12 ký tự, không dùng `admin123`).
   - Đặt `COOKIE_SECURE=true` khi chạy sau HTTPS reverse proxy (Nginx, Caddy, Cloudflare Tunnel...).
   - Giữ `ZALO_MODE=dry-run` ở lần khởi chạy đầu để kiểm tra giao diện, upload Excel, template và scheduler an toàn.

3. Build & khởi động container:

   ```bash
   docker compose up -d --build
   ```

4. Kiểm tra trạng thái:

   ```bash
   docker compose ps
   curl http://127.0.0.1:3000/api/health
   ```

   Dữ liệu bền vững được tách thành 2 named volumes:
   - `notiafterclass_data` → `/data` (chứa `app.db` và thư mục `screenshots/`).
   - `notiafterclass_zalo_profile` → `/data/zalo-profile` (chứa phiên đăng nhập Zalo Web của Chromium).

   Container được cấu hình sẵn `TZ=Asia/Ho_Chi_Minh`, `shm_size: "1gb"` (tránh crash Chromium) và `healthcheck` gọi `/api/health`.

## Hướng dẫn bật `ZALO_MODE=real` và quét QR từ xa

> **Cảnh báo:** Nên kiểm tra kỹ toàn bộ luồng với `ZALO_MODE=dry-run` và gửi thử vào một **nhóm Test riêng** trước khi bật cho các lớp học thật.

1. Đảm bảo đã đặt `ADMIN_PASSWORD` mạnh trong `.env` (khi `NODE_ENV=production` và `ZALO_MODE=real`, server **từ chối khởi động** nếu mật khẩu còn là mặc định hoặc ngắn hơn 8 ký tự).
2. Cập nhật `.env`:

   ```env
   ZALO_MODE=real
   ZALO_HEADLESS=true
   ```

3. Khởi động lại container:

   ```bash
   docker compose up -d
   ```

4. Mở Web quản trị → đăng nhập → vào tab **Kết nối Zalo & Nhật ký**.
5. Nhấn **Lấy / Cập nhật mã QR** để server chụp ảnh QR mới nhất từ `chat.zalo.me` và hiển thị lên Web.
6. Dùng ứng dụng Zalo trên điện thoại quét mã QR. Giao diện Web tự kiểm tra trạng thái mỗi 3 giây và chuyển sang **Đã kết nối** khi đăng nhập thành công. Phiên đăng nhập được lưu bền vững trong volume `notiafterclass_zalo_profile`.
7. Nhập tên **nhóm Test** (khớp chính xác tuyệt đối) và nhấn **Gửi thử** để xác nhận kết nối thực tế trước khi đưa các lớp học vào chạy tự động.

## Lưu ý an toàn & vận hành

- Không commit `.env`, thư mục `data/`, `*.db` hoặc `zalo-profile/` lên kho mã nguồn.
- Khớp tên nhóm Zalo là **so khớp tuyệt đối** (đã trim khoảng trắng). Tránh đặt hai nhóm trùng hệt tên nhau.
- `chat.zalo.me` là giao diện bên thứ ba; khi Zalo cập nhật giao diện DOM/CSS, selector trong `server/src/modules/zalo/realZaloSender.ts` có thể cần bảo trì. Nếu lỗi gửi xảy ra, hãy kiểm tra ảnh chụp màn hình trong tab **Kết nối Zalo & Nhật ký** và dùng nút **Copy** trong **Hàng đợi** để gửi dự phòng.
- Đảm bảo luôn sao lưu định kỳ volume `notiafterclass_data` (`app.db`).
- *Ghi chú môi trường build hiện tại:* Máy Windows cục bộ chưa cài `docker` CLI nên quá trình kiểm tra Docker ở Phase 3 dừng ở rà soát tĩnh cấu hình (`Dockerfile`, `docker-compose.yml`, `.dockerignore`, `.env.example`), chưa chạy `docker build` trực tiếp.
