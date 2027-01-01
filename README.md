# Montakun backend

Một backend chung cho **Montakun Prompts** và **Montakun Video**. Đây là một modular monolith viết bằng TypeScript + [Hono](https://hono.dev), mọi endpoint nằm dưới `/api`, chạy production trên Render, với Fly.io làm máy dự phòng (xem [Deploy](#nhánh-cicd-và-deploy)). Dữ liệu ở Supabase (Postgres + Auth + RLS), file ở Cloudflare R2. Khi phát triển thì không cần gì cả: Postgres chạy bằng PGlite ngay trong process.

Frontend gọi backend qua HTTP: [frontend-prompts](https://github.com/Montakun/frontend-prompts) và [frontend-video](https://github.com/Montakun/frontend-video) chuyển mọi `/api/*` sang đây.

## Chạy local (không cần tài khoản nào)

Cần Node 22.12+ (CI dùng Node 24, xem `.nvmrc`) và pnpm 10.

```bash
pnpm install
```

```bash
pnpm dev
```

Thử http://localhost:4000/api/health và http://localhost:4000/api/prompts. Mặc định:

- **Database:** không đặt `DATABASE_URL` thì backend chạy **PGlite** (Postgres biên dịch sang WASM) ngay trong process, tự chạy `supabase/bootstrap.sql`, mọi migration và seed khi khởi động. Dữ liệu nằm trong bộ nhớ, khởi động lại là về seed gốc. Muốn giữ dữ liệu giữa các lần chạy thì đặt `PGLITE_DATA_DIR=./.pglite`.
- **Đăng nhập:** `AUTH_MODE=dev`. Chọn người dùng seed bằng `POST /api/dev/sign-in { "handle": "minhthu" }` (cookie httpOnly `montakun_dev`), xem danh sách ở `GET /api/dev/users`. Có `admin` (quyền admin) và `moinhat` (tài khoản 2 ngày tuổi, like có trọng số 0).
- **Upload:** không có `R2_*` thì file lưu vào `UPLOAD_DIR` (mặc định `./.uploads`), URL PUT ký HMAC, sống 10 phút, file phục vụ lại ở `/api/uploads/local/<key>`.

Muốn đổi cấu hình thì chép `.env.example` thành `.env`.

## Chạy bằng Docker (Postgres thật)

Cần Docker (Desktop hoặc Engine có Compose v2). Không cần `.env`, không cần tài khoản:

```bash
docker compose up --build
```

`compose.yaml` dựng hai service:

- `db`: `pgvector/pgvector:pg17` (Postgres 17 + pgvector cho trợ lý), dữ liệu ở volume `pgdata`, không mở cổng ra máy.
- `backend`: image từ `Dockerfile` (Node 24 alpine, chạy bằng user `node`, chỉ có dependency production), cổng `4000` chỉ trên `127.0.0.1` (đổi bằng `BACKEND_PORT=4100 docker compose up`). Khi khởi động, server chạy `supabase/bootstrap.sql` + migration chưa chạy (`DB_MIGRATE=1`) rồi thêm seed nếu chưa có (`SEED=1`), sau đó mới nhận request. File upload nằm ở volume `uploads`.

Thử nhanh:

```bash
curl http://localhost:4000/api/health
```

```bash
CRON_SECRET=<giá trị CRON_SECRET trong compose.yaml> scripts/smoke.sh
```

`scripts/smoke.sh` (cần `curl` và `jq`) kiểm tra health (phải là Postgres), feed, tìm kiếm, đăng nhập dev + like, cron từ chối request không có token, rồi gọi cron hai lần (lần hai không được tạo thêm gì). Image chạy `NODE_ENV=production` nên cron luôn cần `CRON_SECRET`.

- **Chỉ để demo.** Compose bật `AUTH_MODE=dev` + `ALLOW_DEV_AUTH=1`: ai mở được cổng 4000 là đăng nhập được thành bất kỳ người dùng seed nào, kể cả `admin`. Vì vậy cổng chỉ mở trên loopback; đừng đổi thành `0.0.0.0` hay mở ra internet.
- `SESSION_SECRET` và `CRON_SECRET` trong compose là giá trị mẫu. Muốn đổi thì đặt trong shell hoặc file `.env` cạnh `compose.yaml` (đã nằm trong `.gitignore`).
- Image chạy `NODE_ENV=production`, nên cookie đăng nhập có cờ `Secure`: trình duyệt chấp nhận trên `http://localhost`, nhưng mở bằng IP LAN qua http thì sẽ không đăng nhập được.
- Xoá sạch dữ liệu: `docker compose down -v`.
- Image dùng riêng: `docker build -t montakun-backend .`, rồi `docker run -p 4000:4000 -e DATABASE_URL=... -e DB_MIGRATE=1 ...`. Không đặt `DATABASE_URL` thì image chạy PGlite trong bộ nhớ. Bản phát hành có sẵn ở `ghcr.io/montakun/backend:<tag>` và `:latest`.

## Lệnh

| Lệnh               | Việc                                                                                                           |
| ------------------ | -------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`         | Chạy API ở cổng 4000, tự tải lại khi sửa code                                                                  |
| `pnpm check`       | Prettier → ESLint → typecheck → test → build, giống hệt CI                                                     |
| `pnpm test`        | Unit test + test API qua `app.request()` trên PGlite + seed (mỗi file test một database mới)                   |
| `pnpm build`       | `dist/index.js` (Vercel), `dist/server.js` (server Node chạy độc lập), `dist/cli.js` (migrate/seed)            |
| `pnpm start:prod`  | `node dist/server.js` (sau `pnpm build`; dùng cho Docker)                                                      |
| `pnpm db:generate` | Sinh migration SQL vào `supabase/migrations` từ `src/db/schema`                                                |
| `pnpm db:migrate`  | Chạy `supabase/bootstrap.sql` + migration chưa chạy lên `DATABASE_URL` (bản build: `node dist/cli.js migrate`) |
| `pnpm db:seed`     | Như trên rồi thêm seed nếu chưa có (bản build: `node dist/cli.js seed`)                                        |
| `pnpm cron`        | Gọi `POST /api/internal/cron/all` trên server local                                                            |

## Database

| `DATABASE_URL` | Chạy gì                     | Migration                                           | Seed                         |
| -------------- | --------------------------- | --------------------------------------------------- | ---------------------------- |
| (trống)        | PGlite trong process        | tự động khi khởi động                               | tự động                      |
| `postgres://…` | Postgres (Docker, Supabase) | `DB_MIGRATE=1` khi khởi động hoặc `pnpm db:migrate` | `SEED=1` hoặc `pnpm db:seed` |

- Schema nằm ở `src/db/schema` (Drizzle). Migration SQL ở `supabase/migrations`: file do `drizzle-kit` sinh và file viết tay (RLS, trigger, RPC). Bảng nào cũng bật RLS.
- `supabase/bootstrap.sql` tạo những thứ Supabase có sẵn (`auth.users`, `auth.uid()`, role `anon`/`authenticated`/`service_role`, schema `extensions` + `unaccent`) để migration chạy được trên Postgres thường. Trên Supabase file này không làm gì.
- Migration đã chạy được ghi vào `supabase_migrations.schema_migrations`, cùng bảng Supabase CLI dùng, nên chạy lại không sao.
- **Seed chỉ là dữ liệu demo** (tài khoản `@montakun.test`, prompt mẫu, dòng Credit). Production bắt đầu trống: backend từ chối `SEED=1` khi `NODE_ENV=production` (trừ bản demo Docker có `ALLOW_DEV_AUTH=1`), và `pnpm db:seed` từ chối database trên Supabase (trừ khi đặt `ALLOW_DEMO_SEED=1` cho một project staging dùng rồi bỏ). Sổ Credit chặn DELETE, nên database đã seed thì không dọn sạch được.
- Admin production: sau khi đăng nhập Google lần đầu, chạy trong Supabase SQL Editor `update public.profiles set role = 'admin' where email = '<gmail>';`.
- Backend kết nối bằng chủ database nên tự kiểm tra quyền trong service; RLS là lớp bảo vệ thứ hai cho ai truy cập thẳng bằng Supabase client.

## Bài Blog của đội Montakun

Mỗi file `content/blog/<slug>.md` là một bài: phần đầu có `title`, `lang` (`vi`/`en`), `tags`, bên dưới là Markdown. Bản dịch nằm ở `content/blog/<slug>.<ngôn ngữ kia>.md` (chỉ cần `title`); `GET /api/articles?locale=en` trả bản đúng ngôn ngữ người đọc nếu có. Backend khởi động với `DB_MIGRATE=1` thì đăng những bài database chưa từng có, đứng tên `IMPORT_AUTHOR_HANDLE`; seed local đăng dưới tên `admin`. Bài đã đăng thì chỉ được thêm bản dịch còn thiếu, ngoài ra không bị đụng tới nữa, kể cả khi admin đã ẩn hay xóa, nên sửa file không làm đổi bài đang hiển thị. LLM không chấm các bài này: chúng được đọc trong pull request.

## Đăng nhập (`AUTH_MODE`)

- `dev` (mặc định khi chưa deploy): `/api/dev/sign-in`, `/api/dev/sign-out`, `/api/dev/users`. Khi `NODE_ENV=production` hoặc chạy trên Vercel (`VERCEL_ENV` là `production`/`preview`) backend từ chối khởi động ở chế độ này, trừ khi đặt `ALLOW_DEV_AUTH=1` (chỉ cho bản demo Docker) và `SESSION_SECRET` dài ít nhất 32 ký tự.
- `supabase` (production): trình duyệt đăng nhập bằng Supabase Auth. Backend đọc cookie `sb-<ref>-auth-token` (kể cả dạng chia `.0`, `.1` và tiền tố `base64-`) mà frontend chuyển tiếp, hoặc header `Authorization: Bearer`. JWT được kiểm tra bằng `SUPABASE_JWT_SECRET` (HS256) hoặc JWKS của project (`NEXT_PUBLIC_SUPABASE_URL/auth/v1/.well-known/jwks.json`). Token phải có `aud=authenticated` và `iss=NEXT_PUBLIC_SUPABASE_URL/auth/v1`. Người dùng mới chưa có profile thì backend tạo. Handle công khai (`/u/<handle>`) lấy từ tên hiển thị, bỏ dấu (`Phúc Trần` → `phuctran`), không bao giờ lấy từ email; trùng thì thêm 4 số ngẫu nhiên.

## Chống DDoS và spam

- **Khóa cửa sau:** đặt `EDGE_SECRET` (từ 32 ký tự, `openssl rand -hex 32`) giống nhau ở website và backend. Khi đó backend chỉ trả lời website, trừ `/api/health` và `/api/internal/*` (đã có token riêng). **Đặt ở website và deploy website trước, rồi mới đặt ở Fly và chạy workflow `render-env`**; làm ngược lại thì website ngừng chạy. Muốn tắt: xóa biến ở backend trước.
- **Giới hạn:** mỗi IP `IP_LIMIT_PER_MINUTE` request/phút (cần `EDGE_SECRET`), mỗi tài khoản `RATE_LIMIT_PER_MINUTE` lần ghi/phút, thêm hạn mức riêng cho bình luận, theo dõi, báo cáo, đăng bài, upload, gọi LLM (`src/http/limits.ts`). Quá `MAX_IN_FLIGHT` request cùng lúc thì trả 503 ngay.
- **Spam:** LLM hệ thống chấm mọi bài. Bài nhập tự động chỉ lên khi được chấm hợp lệ. Bài của người dùng bị chấm sai thì vào hàng chờ duyệt; nếu LLM lỗi thì tài khoản chưa có bài nào phải chờ job `recheck-prompts`.
- **Database:** trình duyệt chỉ dùng Supabase để đăng nhập; vai trò `anon` và `authenticated` không có quyền gì trên bảng và hàm.

## Cron

Ba job chạy định kỳ, gọi bằng `POST` (hoặc `GET` cho Vercel Cron) với `Authorization: Bearer $CRON_SECRET`. Chạy lại bao nhiêu lần cũng không tạo thêm dòng Credit.

| Đường dẫn                             | Việc                                                                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `/api/internal/cron/score-likes`      | Chấm trọng số các like chưa chấm (core `likeWeight`), cộng vào điểm like hợp lệ của phiếu                                       |
| `/api/internal/cron/award-milestones` | Phiếu vượt mốc 50/200/1000 like hợp lệ → Credit pending, giữ 14 ngày, trần tháng                                                |
| `/api/internal/cron/release-credit`   | Credit pending quá hạn giữ → available, báo cho người nhận                                                                      |
| `/api/internal/cron/all`              | Cả ba theo thứ tự (local, Docker)                                                                                               |
| `/api/internal/cron/recheck-prompts`  | LLM chấm các bài chưa có kết quả (lỗi, hết lượt miễn phí): đúng thì đăng, sai thì đưa vào hàng chờ duyệt. Không nằm trong `all` |
| `/api/internal/cron/recheck-articles` | LLM đọc lại các bài viết đang chờ kết quả: đúng thì đăng, sai thì để admin duyệt. Không nằm trong `all`                         |
| `/api/internal/cron/embed`            | Cập nhật tìm kiếm của Mộc cho mọi prompt, skill mới hoặc vừa sửa. Import cũng tự chạy bước này. Không nằm trong `all`           |
| `/api/internal/cron/resize-pictures`  | Tạo bản ảnh WebP nhỏ (480, 960 và 1600 px) cho ảnh kết quả chưa có. Bài mới tự chạy ngay sau khi đăng. Không nằm trong `all`    |
| `/api/internal/cron/fill-needs`       | Gắn nhãn "cần gì để dùng" (chỉ cần chat, cần công cụ, cần API key) cho bài đã đăng chưa có nhãn. Không nằm trong `all`          |

Không đặt `CRON_SECRET` thì cron chỉ chạy được khi `AUTH_MODE=dev` trên máy chưa deploy (local, test); bản demo chạy `NODE_ENV=production` vẫn phải có `CRON_SECRET`. Seed có sẵn việc cho cả ba job: thử `pnpm cron` rồi xem ví của `minhthu`.

## Nhập dữ liệu từ pipeline

Pipeline thu thập prompt ([crawl-tools](https://github.com/Montakun/crawl-tools)) đưa bài từ Reddit, TikTok, Facebook… vào qua `/api/internal/import/*` với `Authorization: Bearer $IMPORT_TOKEN` (không đặt thì chỉ chạy được ở dev local, giống cron).

Mỗi phiếu nhập vào được LLM hệ thống (model verify) đọc trước khi đăng: kết quả `invalid` (không phải prompt thật, sai loại, nội dung không được phép) thì vào hàng chờ duyệt, lý do lưu ở `prompt_verifications`. Lỗi của bộ kiểm tra không chặn việc nhập. Tắt bằng `IMPORT_VERIFY=0`.

| Đường dẫn                                 | Việc                                                                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/internal/import/check`         | Bài nào đã có (trùng `source_url`, hoặc trùng nội dung prompt qua `content_hash`), để pipeline bỏ qua trước khi tải media                   |
| `POST /api/internal/import/uploads`       | URL PUT ký sẵn (R2) cho media, chủ sở hữu là tài khoản curator                                                                              |
| `POST /api/internal/import/prompts`       | Tạo phiếu (tối đa 50/lần), qua kiểm duyệt tự động; `status: "pending_review"` để admin duyệt trước                                          |
| `POST /api/internal/import/check-prompts` | Kiểm tra thử (tối đa 25/lần): LLM hệ thống chấm hợp lệ/không, prompt ảnh có `generate` thì tạo 1 ảnh bằng model "Chạy thử"; không lưu phiếu |
| `GET /api/internal/import/missing-videos` | Bài video mới chỉ có ảnh xem trước, để pipeline tải lại video thật                                                                          |
| `POST /api/internal/import/media`         | Thay file của một bài đã nhập (tìm theo `source_url`), chạy lại kiểm duyệt tự động                                                          |

- Mọi phiếu nhập đứng tên tài khoản `IMPORT_AUTHOR_HANDLE` (mặc định `montakun_curator`), license `custom`, và giữ nguồn gốc ở `source_platform`, `source_url`, `source_author`, `source_posted_at`. API chi tiết phiếu trả thêm `source` để trang hiển thị tác giả gốc.
- Tài khoản curator được tạo ở lần nhập đầu: trên Supabase qua admin API (cần `SUPABASE_SERVICE_ROLE_KEY`), local thì chèn thẳng `auth.users`.
- Trùng lặp không phải lỗi: kết quả từng bài là `created`, `duplicate` (lý do `url` hoặc `content`) hoặc `error`.

## Bài viết (blog), skill và workflow do người dùng đăng

- **Bài viết** (`/api/articles`, module `articles`): suy nghĩ, kinh nghiệm về AI, viết bằng Markdown. LLM hệ thống đọc **cả bài** theo tiêu chí riêng (`ARTICLE_PROMPT` trong `tryrun/ai.ts`) trước khi bài lên. `valid` thì đăng, `invalid` thì vào hàng chờ của admin kèm lý do cho tác giả. LLM lỗi hoặc hết quota thì bài chờ job `recheck-articles` (mỗi giờ), không bao giờ tự lên. Sửa bài thì đọc lại. 3 người báo cáo thì tự ẩn. Admin duyệt ở `/api/admin/articles`.
- **Skill và workflow** là phiếu loại `agent` kèm `newSkill` (giống skill lấy từ GitHub), nên có sẵn lượt thích, bình luận, tìm kiếm và Credit. File đính kèm chỉ nhận `.md` và `.json` đọc được, tối đa 2 MB, không chứa khóa bí mật (`checkSkillFile`); LLM đọc cả mô tả và phần đầu file.
- Skill chỉ hiện công khai khi có ít nhất một phiếu đã đăng dùng nó (`isPublicSkill`).
- `pnpm eval:articles` gửi các bài mẫu (tốt, quảng cáo, rác, lừa đảo) tới LLM thật và so với kết quả mong đợi. Chạy lại mỗi khi sửa tiêu chí hoặc đổi model.
- `pnpm eval:clarify` gửi các câu tả rõ và câu tả chung chung tới model chat thật, xem Mộc có chỉ hỏi lại câu chung chung không. Chạy lại mỗi khi sửa prompt của trợ lý hoặc đổi model.

## Lần thử gần nhất

Trang chi tiết hiện "Thử gần nhất: ngày, model" từ bảng `prompt_trials` (module `trials`), chỉ từ lần chạy thật:

- `member`: người dùng tự chạy rồi báo `works` hoặc `outdated` kèm model đã dùng (`POST /api/prompts/:id/trial`, rút lại bằng `DELETE`). Mỗi người một báo cáo cho mỗi prompt, báo lại thì thay báo cáo cũ.
- `site`: "Chạy thử" trên web, ghi đúng model đã trả lời (kể cả model dự phòng). Prompt ảnh chỉ tính khi ảnh được vẽ từ chính prompt đó; prompt video không tính vì model chat không tạo được video. Provider mock không bao giờ được ghi.

Chưa có lần nào thì API không trả `lastTried`; không lấy ngày đăng thay vào.

## Upload

`POST /api/uploads` kiểm tra loại và dung lượng theo `LIMITS` (ảnh 20 MB, video 100 MB và 60 giây, avatar 2 MB, cover 5 MB, file skill 10 MB) trước khi ký URL. Có `R2_*` thì trả presigned PUT của R2; không có thì trả URL local ký HMAC. Khi nhận file local, backend kiểm tra chữ ký, kích thước (đọc tối đa đúng số byte đã ký, kể cả khi body gửi dạng chunked) và magic bytes, và mỗi key chỉ ghi được một lần; khi trả file thì dùng `Content-Type` đã lưu lúc ký, kèm `X-Content-Type-Options: nosniff`. Ở production mà không có R2, backend đòi `UPLOAD_SIGNING_SECRET` (hoặc `SESSION_SECRET`) dài ít nhất 32 ký tự. Body JSON của mọi request khác tối đa 1 MB.

Thư viện của Montakun Video dùng `purpose: "library"`: video mp4, webm, mov tới 200 MB; ảnh png, jpg, webp tới 10 MB; nhạc mp3, wav, m4a tới 30 MB. Mỗi người gửi tối đa 1.000 MB trong 24 giờ (`LIBRARY_BYTES_PER_DAY`), quá thì 429 với `reason: "library_daily_volume"`. Sau khi PUT xong, trình duyệt gọi `POST /api/assets` với `key` cùng kích thước, thời lượng và `thumbnailKey` (cũng là một file `library`). Backend kiểm tra file đã nằm trong kho và đúng dung lượng đã ký, rồi tạo dòng `assets`. Gọi lại với cùng `key` trả về asset cũ.

## Gen clip (Montakun Video)

- `POST /api/generate` `{ prompt, duration, aspect }` (3–500 ký tự, 5 hoặc 8 giây, `9:16` hoặc `16:9`) tạo job rồi gửi cho provider mặc định. Trả 201 kèm job; provider từ chối thì job là `failed`. Không có provider nào dùng được thì 503 `PROVIDER_UNAVAILABLE` và không tạo job.
- `GET /api/jobs/:id` (chỉ chủ job) vừa trả trạng thái vừa hỏi provider, tối đa 3 giây một lần cho mỗi job dù bao nhiêu tab đang poll. Khi xong, backend chép clip vào kho file (`u/<người dùng>/<asset>.mp4`) và thêm vào `assets`.
- `POST /api/jobs/:id/cancel` (chỉ chủ job) huỷ job và báo provider dừng; gọi lại lần nữa cũng không sao, job đã `done` hoặc `failed` thì 409. Huỷ khi còn xếp hàng thì được trả lượt. Model đã chạy thì có thể vẫn mất tiền, nên ghi vào `usage_ledger` và vẫn tính lượt.
- Trạng thái: `queued → running → done | failed | canceled`. Lỗi trả về trong `error.code`: `PROMPT_BLOCKED`, `PROVIDER_UNAVAILABLE`, `PROVIDER_ERROR` hoặc `TIMEOUT`. Provider tạm không trả lời thì job vẫn `running` và lần poll sau hỏi lại.
- **Quota:** 10 clip mỗi người, 30 clip mỗi team một ngày theo giờ Việt Nam (`user_daily_quota`, `team_daily_quota` trong `app_settings`; `teams.daily_quota` đè mức chung của team). Hết lượt thì 429 `QUOTA_EXCEEDED` kèm `scope`, `limit`, `resetAt`. Job lỗi được trả lại lượt. `GET /api/generate` cho biết còn bao nhiêu.
- **Ngân sách:** `budget_usd` (mặc định 20 USD mỗi tháng, theo giờ Việt Nam) là trần cứng. Trước khi gửi job, backend cộng số đã chi trong tháng ở `usage_ledger`, số đang giữ cho job chưa xong và ước tính của job mới (giây × `provider_config.price_draft_usd`); vượt trần thì 503 `BUDGET_EXCEEDED`. Provider miễn phí không bị chặn. Gửi job mà không nhận được trả lời (quá giờ, đứt kết nối) thì vẫn tính theo ước tính, vì provider có thể vẫn tạo clip và thu tiền. Lần đầu chạm 80% thì gửi email cho chủ dự án (`FEEDBACK_EMAIL_TO`).
- **Cache:** cùng prompt (đã chuẩn hoá), model, thời lượng và tỉ lệ thì trả ngay clip cũ (`cached: true`, 201 với job `done`), không tính lượt, không tốn tiền. Gửi `fresh: true` để luôn tạo clip mới. Bản trong thư viện của người sau **dùng chung file** với clip gốc, nên trước khi xoá file trong kho phải chắc không còn `assets` nào khác cùng `storage_key`.
- **Provider trả phí** chạy qua fal.ai, dùng chung `FAL_KEY`: `fal` = Wan 2.2 (480p, 0,04 USD/giây), `veo` = Veo 3.1 Lite (720p không tiếng, 0,03 USD/giây; model chỉ nhận 4, 6, 8 giây nên 5 giây thành 6). Google đã gỡ Veo 3.1 Lite khỏi Gemini API từ 22/10/2026. Migration thêm sẵn hai dòng vào `provider_config` ở trạng thái tắt; muốn dùng thì bật `enabled` và `is_default` (và bỏ `is_default` của `mock`). Provider trả phí mà chưa có giá thì bị từ chối. "Chạy thử" của Prompts không dùng provider trả phí.
- **Webhook:** đặt `WEBHOOK_BASE_URL` (địa chỉ công khai của backend) thì fal gọi `POST /api/webhooks/<provider>` khi clip xong, nên clip được lưu cả khi người dùng đã đóng tab. Chữ ký Ed25519 kiểm bằng khoá công khai của fal, không cần secret. Tin nhắn chỉ là tín hiệu: backend vẫn hỏi lại fal, nên gửi lặp cũng không sao. Đường dẫn này không cần `EDGE_SECRET`.
- **Ảnh → video:** gửi `imageAssetId` (ảnh png, jpg hoặc webp trong thư viện của chính người dùng) để làm khung đầu. `GET /api/generate` trả `imageToVideo` cho biết model hiện tại có hỗ trợ không. `GET /api/assets?kind=image` liệt kê thư viện, mới nhất trước.
- Mock chỉ dùng khi chạy local và trong bản demo Docker. Server thật mà vẫn để `mock` thì `POST /api/generate` trả 503 `PROVIDER_UNAVAILABLE`, để clip mẫu không lọt vào kho thật. Mock chạy 8–15 giây, prompt có `#fail` thì lỗi, clip mẫu nằm trong `samples/`.

## Chống lạm dụng và kiểm duyệt

- Mọi request ghi (không phải GET) bị giới hạn theo người dùng, hoặc IP khi ẩn danh: `RATE_LIMIT_PER_MINUTE` (mặc định 120/phút), lưu trong bộ nhớ, hoặc Upstash khi có `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`. Vượt thì 429 `RATE_LIMITED` kèm `Retry-After`. IP của người ẩn danh lấy từ socket; chỉ khi `TRUST_PROXY=1` (mặc định bật nếu có biến `VERCEL`) mới đọc hop đầu của `X-Forwarded-For` / `X-Real-IP`. Chỉ bật sau proxy ghi đè các header này.
- Đăng tối đa 20 phiếu/ngày theo giờ Việt Nam (bản nháp không tính).
- Có `TURNSTILE_SECRET_KEY` thì đăng phiếu, bình luận, báo cáo phải kèm `turnstileToken`.
- Khi đăng, bộ lọc từ khoá (jailbreak, deepfake, NSFW) chuyển phiếu sang `pending_review`.
- Khi đăng (hoặc sửa phiếu đang hiển thị), LLM hệ thống (`CF_LLM_MODEL`) đọc prompt xem có phải prompt thật, dùng lại được không. `invalid` thì phiếu vào hàng chờ duyệt (`moderation_flags` có `llm:invalid`), lý do lưu như một lần verify để tác giả xem; `valid` thì cũng lưu và tặng credit chia sẻ (như bấm verify). LLM lỗi hoặc hết quota thì phiếu vẫn đăng bình thường. Biến `PUBLISH_VERIFY` (`auto` mặc định = bật khi `AI_PROVIDER=cloudflare`, `0`, `1`).
- Chạy thử dạng chat dùng model chat riêng của Montakun nếu có `CHAT_URL`: Qwen3-VL-4B fine-tune trên H100 (LoRA, dữ liệu sinh từ các prompt đã đăng), bản GGUF 4-bit chạy bằng llama.cpp `llama-server` (API kiểu OpenAI, nhận ảnh qua `--mmproj`) trên máy Oracle Cloud Always Free. Biến: `CHAT_URL` (kết thúc bằng `/v1`), `CHAT_API_KEY` (khớp `--api-key` của llama-server), `CHAT_MODEL`, `CHAT_TIMEOUT_MS` (mặc định 75000). Model riêng lỗi hoặc quá thời gian thì tự hỏi Workers AI (`CF_LLM_MODEL`).
- Ảnh đính kèm (và ảnh poster của video) được quét NSFW lúc đăng, kể cả phiếu nhập từ pipeline, bằng model kiểm duyệt tự train của Montakun: CLIP ViT-B/16 fine-tune 4 lớp (safe, suggestive, explicit, violence), bản ONNX int8 trong `models/` (train trên H100, test accuracy 97,3%, bắt được 98,8% ảnh nhạy cảm, chặn nhầm 4% ảnh an toàn). Model chạy ngay trong backend trên CPU (onnxruntime-node, ~100 ms/ảnh, thêm ~200 MB RAM, nạp ở lần quét đầu). Tổng xác suất các lớp nhạy cảm ≥ ngưỡng thì phiếu vào hàng chờ duyệt (`pending_review`), lý do trong `moderation_flags`, ví dụ `nsfw_model:explicit:0.93`. Không đọc/giải mã được file thì cũng vào hàng chờ (`media_scan:*`). Biến: `MEDIA_SCAN` (`auto` mặc định = bật khi deploy, `off`, `onnx` = bật cả khi chạy local), `MEDIA_SCAN_THRESHOLD` (mặc định 0.5 theo `models/moderation.meta.json`), `MEDIA_SCAN_VIDEO` (`review` mặc định: video không có poster vào hàng chờ; `allow`: cho qua), `MEDIA_SCAN_MODEL_DIR` (mặc định `models`). Perceptual hash (chống đăng lại) sẽ là một `MediaScanner` khác.

## Cấu trúc

```
src/
  index.ts            entry cho Vercel (export default app)
  standalone.ts       server Node (pnpm dev, dist/server.js)
  env.ts              nơi duy nhất đọc biến môi trường và secret
  auth/               đăng nhập dev (cookie) và Supabase (JWT)
  http/               Hono app, lỗi { error: { code, message } }, phân trang, rate limit, Turnstile
  modules/
    accounts/         /me, /dev/*
    prompts/          feed, chi tiết, đăng/sửa/xoá phiếu, skill
    social/           like, lưu, bình luận, theo dõi, thông báo, hồ sơ, bảng xếp hạng
    credit/           ví, cron chấm like / thưởng mốc / nhả Credit, thu hồi
    moderation/       báo cáo, hàng đợi admin, nhật ký, kiểm duyệt tự động
    articles/         bài viết về AI: đăng, sửa, LLM đọc duyệt, báo cáo, hàng chờ admin
    settings/         app_settings (mốc, thời gian giữ, trần tháng…)
    uploads/          /uploads (R2 hoặc đĩa local)
    assets/           thư viện của Montakun Video: ghi nhận file đã upload
    video/            provider adapter (mock, fal, veo), job gen clip, quota, cache, ngân sách
  db/                 schema Drizzle, kết nối PGlite/Postgres, migrate, seed
  storage/            R2, lưu local, giới hạn file
  shared/             core (luật Credit, số phiếu, giờ VN…) và timeline: bản gốc, frontend chép lại
  test/               helper tạo PGlite + seed và API cho test
scripts/
  render-*.sh, fly-deploy.sh   deploy và chép biến môi trường
  smoke.sh            kiểm tra nhanh một backend đang chạy (Docker, CI)
supabase/
  bootstrap.sql       phần Supabase có sẵn, cho Postgres thường
  migrations/         SQL: bảng (drizzle-kit) + RLS, trigger, RPC (viết tay)
```

Mỗi module chỉ lộ ra qua `index.ts`, và ESLint chặn import thẳng vào bên trong module khác. Backend không import Next.js hay React. Hợp đồng API: `docs/requirements/api-contract.md` ở workspace Montakun.

**Code dùng chung:** `src/shared/core` và `src/shared/timeline` là bản gốc. Frontend giữ bản chép trong `packages/core` và `packages/timeline`. Sửa ở đây trước, rồi chép sang frontend trong cùng đợt.

## Nối Supabase và R2

1. Tạo project Supabase, cài [Supabase CLI](https://supabase.com/docs/guides/cli), rồi chạy trong repo này:
   ```bash
   supabase link --project-ref <your-ref>
   ```
   ```bash
   supabase db push
   ```
2. Đặt `DATABASE_URL` (pooler), `AUTH_MODE=supabase`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_JWT_SECRET` (nếu project còn dùng HS256), `CRON_SECRET` và các biến R2 (xem `.env.example`). Thiếu R2 thì production phải có `UPLOAD_SIGNING_SECRET` hoặc `SESSION_SECRET` (≥ 32 ký tự), nếu không backend từ chối khởi động.

## Nhánh, CI/CD và deploy

- **`main` được khoá.** Không ai đẩy thẳng vào `main`. Mọi thay đổi đi qua Pull Request, CI phải xanh, và chỉ chủ dự án (@jeikai) được merge.
- **Mỗi lần push lên bất kỳ nhánh nào** và mỗi PR vào `main`:
  - `Lint, format, test, build`: Prettier → ESLint → typecheck → test (PGlite) → build.
  - `Postgres integration`: Postgres 17 (service container), `node dist/cli.js seed` hai lần (migration + seed phải chạy lại được), chạy `dist/server.js` rồi `scripts/smoke.sh`.
  - `Docker image`: build image (cache GHA), `docker compose up --wait`, rồi `scripts/smoke.sh` trên compose.
  - `Secret scan (gitleaks)`, `Dependency audit`, và CodeQL (workflow riêng).
- **Deploy production:** merge PR vào `main`, rồi gắn tag `v*` lên commit đó. CI chạy lại các bước kiểm tra, đẩy image lên `ghcr.io/montakun/backend:<tag>`, rồi chạy song song hai job:
  - `Deploy to production (Render)` (`scripts/render-deploy.sh`): Render build `Dockerfile` của đúng commit đó. Bản mới không qua health check thì bản cũ chạy tiếp.
  - `Deploy to standby (Fly.io)` (`scripts/fly-deploy.sh`): Fly chạy image vừa đẩy.
- **Render (chính)**: web service `montakun-backend`, gói free, Singapore, tự deploy tắt. Gói free ngủ sau 15 phút không có request và có 750 giờ mỗi tháng cho cả workspace, vừa đủ cho một service chạy liên tục.
- **Fly.io (dự phòng)**: tắt khi không có request, tự bật khi có request đầu tiên. Hai bên dùng chung database và R2 nên chuyển qua lại không mất dữ liệu.
- **Tự chuyển backend** nằm ở frontend-prompts (`src/lib/backend-pool.ts`): Render không trả lời thì các request sau đi sang Fly.io, Render sống lại thì tự quay về.
- **Giám sát**: `ops/monitor` là một Cloudflare Worker chạy mỗi 10 phút. Nó giữ Render thức và gửi email khi Render, website hoặc database lỗi, khi có từ 5 lỗi 500 trong 10 phút, và khi mọi thứ chạy lại.
- **Góp ý của người dùng:** `POST /api/feedback` lọc từ lăng mạ (danh sách từ, rồi LLM), lưu vào bảng `feedback`, xem ở Admin → Góp ý, và gửi email qua Cloudflare Email Sending khi có `FEEDBACK_EMAIL_TO`. Token Cloudflare (`CF_EMAIL_TOKEN`, hoặc `CF_AI_TOKEN`) cần thêm quyền gửi email. Email lỗi thì cron `mail-feedback` gửi lại mỗi giờ.
- **Cài đặt một lần:** GitHub → Settings → Environments → `production` cần secret `RENDER_API_KEY`, `FLY_API_TOKEN`, `CRON_SECRET` và variable `FLY_APP` (thêm `RENDER_PUBLIC_URL` nếu URL khác `https://montakun-backend.onrender.com`). Secret của app đặt một chỗ là Fly.io (`fly secrets set`), rồi chạy workflow `Render settings (production)` để chép sang Render. Thêm biến mới thì thêm tên vào `scripts/render-env.sh`.
- **Rollback:** Actions → `Rollback` → nhập tag cũ. Migration không bị đảo ngược.
- **Cron production:** workflow `Cron (production)` gọi `POST /api/internal/cron/all`, vào Render hoặc Fly.io nếu Render không trả lời. GitHub thường chạy lịch này trễ vài giờ; các job chạy lại bao nhiêu lần cũng không sao.
- **CORS:** `CORS_ORIGINS` (mặc định `https://montakun.com,https://www.montakun.com`). Website gọi `/api` trên chính domain của nó nên bình thường không cần CORS.
- **IP người dùng:** trên Fly backend chỉ đọc `Fly-Client-IP`; trên Render đọc hop đầu của `X-Forwarded-For` (`TRUST_PROXY=1`), do Vercel ghi.
- Entry `src/index.ts` + `vercel.json` vẫn giữ để có thể chạy backend trên Vercel Functions nếu cần, nhưng CI không còn deploy lên Vercel.
