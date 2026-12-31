# NotiAfterClass

Phần mềm Windows giúp tự động soạn và gửi thông báo sau mỗi buổi học từ file Excel (`.xlsx`) vào đúng nhóm Zalo của từng lớp.

---

## Tải về cho Windows

👉 **[Tải bản mới nhất tại GitHub Releases](https://github.com/yazfboy/NotiAfterClass/releases/latest)**

| Phiên bản | Dung lượng | Phù hợp với |
| --- | --- | --- |
| **`NotiAfterClass-0.1.0-Portable.exe`** *(Khuyên dùng)* | ~110 MB | Tải về bấm đúp chạy ngay, không cần cài đặt |
| **`NotiAfterClass-Setup-0.1.0.exe`** | ~124 MB | Bộ cài đặt có sẵn biểu tượng ngoài Desktop & Start Menu |

- **Yêu cầu:** Windows 10/11 (64-bit), có sẵn Microsoft Edge hoặc Google Chrome.
- **Lưu ý lần mở đầu:** Nếu Windows hiện cảnh báo màu xanh (*Windows protected your PC*), bấm **More info** → **Run anyway** (do ứng dụng cá nhân chưa mua chứng chỉ ký số).

---

## Hướng dẫn sử dụng nhanh (4 bước)

1. **Thêm lớp học:** Mở tab **Lớp học**, nhập tên lớp, **tên nhóm Zalo chính xác tuyệt đối**, giờ kết thúc mặc định và thời gian chờ sau buổi học (mặc định `15` phút).
2. **Nạp lịch từ Excel:** Tại màn hình **Hôm nay**, kéo-thả file `.xlsx` vào khung nạp nhanh (hoặc bấm **Tải file mẫu** để dùng sẵn). Nếu file có nhiều sheet hoặc tên cột riêng, mở tab **Nhập Excel** để ghép cột và lưu mẫu dùng lại.
3. **Kiểm tra an toàn trước:** Lần đầu mở app luôn ở chế độ **Chạy thử an toàn** — bạn có thể xem trước tin nhắn, sửa, hoãn, hủy hoặc bấm **Kiểm tra lịch ngay** mà không gửi tin thật vào Zalo.
4. **Kết nối Zalo & gửi thật:**
   - Gạt công tắc sang **Gửi Zalo thật**.
   - Vào tab **Kết nối Zalo & Nhật ký** → bấm **Lấy / Cập nhật mã QR** (chờ khoảng 5–10 giây ở lần đầu), hoặc bấm **Mở cửa sổ Zalo Web**.
   - Dùng Zalo trên điện thoại quét mã QR 1 lần để đăng nhập.
   - Dùng ô **Gửi thử vào nhóm Test** để kiểm tra trước khi cho tự động gửi vào nhóm lớp thật.

---

## Tính năng chính

- **Dùng ngay trên máy cá nhân:** Không cần cài đặt phức tạp hay đăng nhập tài khoản quản trị khi mở bản `.exe`.
- **Nạp Excel linh hoạt:** Hỗ trợ cả 1 sheet chung và nhiều sheet (mỗi lớp 1 sheet), xem trước dòng hợp lệ/lỗi trước khi nhập, nút **Đọc lại file gần nhất** 1 chạm.
- **Mẫu tin thông minh:** Tự động ẩn mục Bài tập hoặc Lời dặn nếu ô Excel để trống; cho phép mẫu riêng theo từng lớp và sửa tay trước khi gửi.
- **Tự động & an toàn:** Tự gửi theo giờ Việt Nam (`Asia/Ho_Chi_Minh`), hỗ trợ chế độ **Chờ duyệt tay**, tự chuyển **Quá hạn** khi trễ quá ngưỡng (không tự gửi lúc nửa đêm).
- **Cảnh báo chạy thử & mở lại để gửi thật:** Khi đang ở chế độ **Chạy thử (Dry-run)**, ứng dụng hiển thị banner cảnh báo rõ ràng ở đầu trang. Các buổi đã chạy thử có thể bấm **Mở lại để gửi thật** ngay trong **Hàng đợi** sau khi chuyển sang chế độ Zalo thật.
- **Dọn dẹp / Reset có xác nhận:** Nút **Dọn dẹp / Reset** trên thanh công cụ cho phép xóa buổi đã xong, xóa toàn bộ lịch học, xóa tất cả lớp hoặc reset toàn bộ app về như mới (kèm tùy chọn xóa phiên đăng nhập Zalo và hộp thoại xác nhận).
- **Chạy nền tiện lợi:** Đóng cửa sổ (`X`) phần mềm thu nhỏ xuống khay hệ thống góc phải màn hình để tiếp tục canh giờ gửi; có tùy chọn **Khởi động cùng Windows**.
- **Chống gửi trùng, gửi nhầm & giữ nguyên xuống dòng:** Chỉ gửi khi tìm thấy **đúng 1 nhóm khớp chính xác tên**, khóa không gửi lại buổi đã `Đã gửi`, và gửi tin nhiều dòng qua clipboard kèm kiểm chứng nội dung khung soạn trước khi gửi.

---

## Câu hỏi thường gặp (FAQ)

- **Đóng cửa sổ app có tự gửi tin nữa không?**
  Có. Khi bấm nút `X`, app chỉ thu nhỏ xuống khay hệ thống (System Tray). Muốn tắt hẳn, chuột phải vào icon chuông xanh ở góc dưới phải màn hình → chọn **Thoát hoàn toàn**.
- **Dữ liệu và phiên đăng nhập Zalo lưu ở đâu?**
  Mọi dữ liệu (danh sách lớp, lịch gửi, nhật ký và phiên Zalo) đều lưu riêng trên máy bạn tại `%APPDATA%\NotiAfterClass\data`. Tắt máy mở lại không bị mất.
- **Có bị gửi trùng hoặc gửi nhầm nhóm không?**
  Không. Mỗi buổi học đã gửi sẽ được khóa vĩnh viễn kể cả khi bạn nạp lại file Excel cũ. Nếu không tìm thấy nhóm hoặc có từ 2 nhóm trùng tên, app sẽ chặn gửi và chụp ảnh lỗi để bạn kiểm tra.
- **Có dùng chung Zalo trên Chrome cá nhân không?**
  Không. App dùng một phiên trình duyệt tách riêng (tận dụng Edge/Chrome sẵn có trên máy) để không ảnh hưởng tới tab hay tài khoản cá nhân bạn đang mở. Bạn chỉ cần quét QR 1 lần trong app.

---

<details>
<summary><strong>Dành cho lập trình viên (chạy mã nguồn, kiểm thử, build .exe & Docker)</strong></summary>

### Yêu cầu môi trường
- Node.js `>= 22.13.0` (khuyến nghị Node.js `24.x`, dùng `node:sqlite` tích hợp sẵn).
- npm `>= 10`.

### Chạy local & kiểm thử
```bash
npm install
npx playwright install chromium
npm run build
npm test          # chạy toàn bộ unit + integration + E2E (ZALO_MODE=fake)
npm start         # mặc định cổng 3001: http://127.0.0.1:3001 (tài khoản dev: admin / admin123)
```
Nếu muốn chạy local với file `.env` (tự nạp biến môi trường từ Node 22/24):
```bash
cp .env.example .env
# Chỉnh PORT, ADMIN_PASSWORD (>= 12 ký tự), ZALO_MODE... trong .env
node --env-file=.env dist/server/src/index.js
```
> **Lưu ý cổng:** Khi chạy local mà không đặt biến `PORT`, server mặc định lắng nghe cổng **`3001`**. Khi chạy bằng Docker (`docker-compose.yml`), server dùng cổng **`3000`** và mặc định chỉ bind loopback `127.0.0.1:3000`.

### Tự build bản Windows `.exe`
```bash
npm install
npm run dist:win
```
Kết quả xuất ra thư mục `release/` (`NotiAfterClass-0.1.0-Portable.exe` và `NotiAfterClass-Setup-0.1.0.exe`).

### Triển khai bằng Docker
1. Sao chép `.env.example` thành `.env`, đổi `ADMIN_PASSWORD` mạnh (**tối thiểu 12 ký tự**, không dùng `admin123` hoặc bất kỳ giá trị nào bắt đầu bằng `CHANGE_ME*`) và đặt `COOKIE_SECURE=true` nếu chạy sau HTTPS reverse proxy.
2. Khởi chạy:
   ```bash
   docker compose up -d --build
   ```
3. Kiểm tra: `curl http://127.0.0.1:3000/api/health`.
4. **Cấu hình bảo mật & vận hành mặc định trong `docker-compose.yml`:**
   - Container chạy bằng user non-root `app` (`uid 1001`) với lệnh trực tiếp `node dist/server/src/index.js`.
   - Mặc định bind `"127.0.0.1:${PORT:-3000}:3000"` (nên đặt Nginx/Caddy/Cloudflare phía trước nếu truy cập từ ngoài).
   - Bật `init: true`, `stop_grace_period: 30s`, `security_opt: ["no-new-privileges:true"]`, `mem_limit: 2g`, `pids_limit: 512` và log rotation (`json-file`, `max-size: 10m`, `max-file: 3`).
   - Dữ liệu bền vững dùng **1 volume duy nhất** `notiafterclass_data` gắn tại `/data` (chứa SQLite `app.db`, `screenshots/` và `zalo-profile/` — tránh volume lồng nhau).
   - Khi `NODE_ENV=production` (với **mọi** `ZALO_MODE`, không chỉ `real`) hoặc `REQUIRE_STRONG_ADMIN_PASSWORD=true`, server sẽ từ chối khởi động nếu mật khẩu quản trị ngắn hơn 12 ký tự, là mật khẩu mặc định hoặc bắt đầu bằng `CHANGE_ME*`.

</details>
