# Chạy Montakun trên một VPS

Website và backend chạy trong Docker trên một máy, khách vào qua Cloudflare Tunnel. Máy không mở cổng web nào, chỉ mở SSH. Database (Supabase) và ảnh, video (R2) vẫn ở ngoài, nên máy hỏng thì dựng lại từ đầu mà không mất dữ liệu.

## Cài một lần

1. Thuê máy Debian 13 hoặc Ubuntu 24.04 (x86-64, từ 2 GB RAM, ở Singapore cho gần database).
2. Tạo khóa cho CI: `ssh-keygen -t ed25519 -N '' -C montakun-ci -f montakun-ci`.
3. Chép thư mục này lên máy rồi chạy `sudo bash setup.sh "<nội dung montakun-ci.pub>"`.
4. Cloudflare → Networking → Tunnels: tạo tunnel, trỏ hostname tới `http://frontend:3000`. Ghi `TUNNEL_TOKEN=...` vào `/opt/montakun/.env`, rồi `cd /opt/montakun && docker compose up -d --no-deps tunnel`.
5. Trên GitHub, ở **cả hai repo** `backend` và `frontend-prompts`:
   - Repository variable `VPS_ENABLED` = `1`.
   - Secret trong environment `production`: `VPS_HOST` (địa chỉ máy), `VPS_KNOWN_HOSTS` (kết quả `ssh-keyscan -t ed25519 <địa chỉ>`, so với khóa hiện trên máy), `VPS_SSH_KEY` (nội dung file `montakun-ci`). Địa chỉ máy là secret vì log Actions của repo công khai ai cũng đọc được.
   - Riêng `frontend-prompts`: repository variables `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `R2_PUBLIC_BASE_URL`. Chúng được đóng cứng lúc build image.
6. Backend: Actions → `VPS (production)`, tick **Copy the settings** và nhập tag. Sau đó chạy workflow cùng tên ở frontend-prompts.

## Dùng hằng ngày

- **Deploy:** gắn tag `v*` như cũ. Bản mới không khỏe thì máy tự quay về bản trước.
- **Rollback:** chạy workflow `VPS (production)` với tag cũ.
- **Đổi secret:** sửa trên Fly.io, rồi chạy workflow với ô **Copy the settings**.
- **Sửa `compose.yaml` hoặc `deploy.sh`:** chép lên máy và chạy lại `setup.sh`.
- Mỗi lần deploy website ngắt vài giây. Backend trên máy tắt thì website tự dùng Render.
