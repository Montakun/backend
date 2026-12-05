# Montaku backend

Một backend chung cho **Montaku Prompts** và **Montaku Video**. Đây là một modular monolith viết bằng TypeScript + [Hono](https://hono.dev), mọi endpoint nằm dưới `/api`, chạy trên Vercel Functions. Dữ liệu ở Supabase (Postgres + Auth + RLS), file ở Cloudflare R2.

Frontend gọi backend qua HTTP: [frontend-prompts](https://github.com/Montakun/frontend-prompts) và [frontend-video](https://github.com/Montakun/frontend-video) chuyển mọi `/api/*` sang đây.

## Chạy local (không cần tài khoản nào)

Cần Node 22.12+ (CI dùng Node 24, xem `.nvmrc`) và pnpm 10.

```bash
pnpm install
```

```bash
pnpm dev
```

Thử http://localhost:4000/api/health. Mặc định `DATA_SOURCE=mock`: dữ liệu mẫu trong bộ nhớ, không gọi mạng, không tốn tiền. Muốn đổi cấu hình thì chép `.env.example` thành `.env`. Đặt `MOCK_VIEWER=1` để giả lập người dùng @minhthu đã đăng nhập.

## Lệnh

| Lệnh               | Việc                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`         | Chạy API ở cổng 4000, tự tải lại khi sửa code                                                                 |
| `pnpm check`       | Prettier → ESLint → typecheck → test → build, giống hệt CI                                                    |
| `pnpm test`        | Unit test (Vitest), gồm cả test API qua `app.request()` và test migration trên Postgres trong bộ nhớ (PGlite) |
| `pnpm format`      | Prettier ghi lại file (hook pre-commit cũng tự chạy cho file đã stage)                                        |
| `pnpm db:generate` | Sinh migration SQL vào `supabase/migrations` từ `src/db/schema`                                               |

## Cấu trúc

```
src/
  index.ts            entry cho Vercel (export default app)
  standalone.ts       chạy local bằng Node (pnpm dev)
  env.ts              nơi duy nhất đọc biến môi trường và secret
  services.ts         gom các module cho một request
  http/               Hono app, lỗi theo chuẩn SRS { error: { code, message } }, Supabase theo cookie
  modules/
    accounts/         GET /api/me
    prompts/          GET /api/prompts, /api/prompts/:slug, /latest-serial, POST /:id/like, /:id/copy
    video/            provider adapter (mock); job gen, quota, budget từ Sprint 7
  db/                 schema Drizzle cho mọi bảng
  storage/            R2: presigned upload, giới hạn file
  shared/             core (luật Credit, số phiếu…) và timeline: bản gốc, frontend chép lại
supabase/migrations/  SQL cho Supabase CLI: bảng + RLS, trigger, RPC
```

Mỗi module chỉ lộ ra qua `index.ts`, và ESLint chặn import thẳng vào bên trong module khác. Backend không import Next.js hay React.

**Code dùng chung:** `src/shared/core` và `src/shared/timeline` là bản gốc. Frontend giữ bản chép trong `packages/core` và `packages/timeline`. Sửa ở đây trước, rồi chép sang frontend trong cùng đợt.

## Nối Supabase và R2

1. Tạo project Supabase, cài [Supabase CLI](https://supabase.com/docs/guides/cli), rồi chạy trong repo này:
   ```bash
   supabase link --project-ref <your-ref>
   ```
   ```bash
   supabase db push
   ```
2. Đặt `DATA_SOURCE=supabase` và các biến Supabase, R2 (xem `.env.example`).

## Nhánh, CI/CD và deploy

- **`main` được khoá.** Không ai đẩy thẳng vào `main`. Mọi thay đổi đi qua Pull Request, CI phải xanh, và chỉ chủ dự án (@jeikai) được merge.
- **Mỗi lần push lên bất kỳ nhánh nào** và mỗi PR vào `main`: Prettier → ESLint → typecheck → test → build.
- **Deploy production:** merge PR vào `main`, rồi gắn tag lên commit đó:
  ```bash
  git checkout main && git pull
  ```
  ```bash
  git tag v0.1.0 && git push origin v0.1.0
  ```
  CI chạy lại các bước kiểm tra. Nếu tag không nằm trên `main` thì CI dừng, còn nếu qua hết thì CI deploy lên Vercel.
- **Cài đặt một lần cho deploy:** tạo project trên Vercel cho repo này (framework Hono, nhập env theo `.env.example`), rồi thêm ba secret vào GitHub (Settings → Secrets and variables → Actions): `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`. File `vercel.json` tắt tự deploy theo git, nên chỉ tag mới deploy.
