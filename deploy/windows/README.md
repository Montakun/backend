# Chạy backend trên PC Windows

Backend chạy thẳng bằng Node trên PC, ra internet qua Tailscale Funnel. Database (Supabase) và ảnh (R2) vẫn ở ngoài, nên PC hỏng cũng không mất dữ liệu. Chuyển backend về PC **không** giảm băng thông Supabase.

Đang ở giai đoạn chạy thử: website vẫn dùng Render, PC chưa phục vụ khách.

## Cài

Cần có sẵn `git`, `pnpm` và Tailscale. Node được tải riêng vào thư mục cài, không đụng Node của app khác.

1. Chạy `powershell -ExecutionPolicy Bypass -File setup.ps1`. Lần đầu script tạo thư mục `D:\Deploy\montakun-backend`, khóa quyền đọc rồi dừng vì chưa có `.env`.
2. Tạo `.env` trong thư mục đó với các biến giống hệt Render (Render → montakun-backend → Environment). Bỏ các biến `NODE_ENV`, `HOST`, `PORT`, `DB_MIGRATE`, `SEED`, `TRUST_PROXY`, `AUTH_MODE`: script tự đặt. Không gửi file này qua chat hay GitHub.
3. Chạy lại `setup.ps1`. Cửa sổ thường: backend chạy khi đăng nhập Windows. Cửa sổ **Run as administrator**: backend chạy ngay khi bật máy.
4. Mở ra internet ở cổng riêng: `tailscale funnel --bg --https=8443 http://127.0.0.1:4100`. Cổng 443 của máy đang dành cho app khác, không dùng `tailscale funnel reset`.

## Hằng ngày

- **Cập nhật:** 5 phút một lần PC tìm tag `v*` mới đã qua hết CI, tức là đã chạy trên Render. Bản mới được thử ở cổng 4101 trước khi thay bản cũ. Bản không chạy được bị ghi vào `bad-releases.txt`. PC không chạy migration, Render làm việc đó.
- **Log:** `logs\supervisor.log`, `logs\server-4100.*.log`, `logs\build.log`.
- **So sánh:** `logs\compare.csv` ghi thời gian trả trang danh sách prompt của PC và Render, 10 phút một lần. PC được đo ngay trên máy, chưa tính đường Funnel.
- **Dừng:** `Disable-ScheduledTask Montakun-Backend`, `Stop-ScheduledTask Montakun-Backend`, rồi tắt tiến trình có số trong `server.pid`.
- **Đóng địa chỉ công khai:** `tailscale funnel --https=8443 off`.
