---
title: Cài skill từ Montakun vào Claude Code
lang: vi
tags: skill, claude-code, hướng-dẫn
---

Skill là một thư mục có file `SKILL.md`, dạy AI làm một việc theo cách nhất định: viết commit, soát tài liệu, tìm hiểu vì sao một đoạn code tồn tại. Khi bạn nhờ đúng việc đó, Claude tự mở skill ra đọc.

## Bước 1: chọn skill và mở trang nguồn

Ví dụ, [Commit archaeologist](https://montakun.com/vi/p/commit-archaeologist-630) giúp tìm hiểu lịch sử của một đoạn code. Trang của skill hiện nội dung `SKILL.md` và link tới bài gốc trên GitHub.

Hãy mở link gốc. Nhiều skill không chỉ có một file: skill này còn gọi một script trong thư mục `scripts/`. Nếu chỉ chép `SKILL.md`, nó sẽ báo thiếu file.

## Bước 2: đọc trước khi cài

Skill là lời dặn mà AI sẽ làm theo trên máy bạn. Đọc qua `SKILL.md` và các script đi kèm. Chú ý nếu có lệnh xóa file, gửi dữ liệu ra ngoài, hoặc dòng `allowed-tools` cho phép quá nhiều thứ.

## Bước 3: chép vào đúng thư mục

- `~/.claude/skills/<tên-skill>/`: dùng cho mọi dự án của bạn
- `.claude/skills/<tên-skill>/`: chỉ dùng trong một dự án

Tải repo gốc về rồi chép **cả thư mục** của skill:

```bash
git clone --depth 1 https://github.com/Shubhamsaboo/awesome-llm-apps
mkdir -p ~/.claude/skills
cp -r awesome-llm-apps/agent_skills/commit-archaeologist ~/.claude/skills/
```

Kiểm tra lại, bạn phải thấy file `SKILL.md`:

```bash
ls ~/.claude/skills/commit-archaeologist
```

Nếu skill chỉ có một file, bạn tạo thư mục rồi dán nội dung vào `SKILL.md` là đủ.

## Bước 4: chạy thử

Mở Claude Code trong một dự án có Git và gõ:

```text
/commit-archaeologist
```

Hoặc hỏi bình thường, ví dụ "Vì sao hàm này được viết như vậy?". Claude sẽ tự chọn skill nếu câu hỏi khớp với mô tả của nó.

## Nếu Claude không dùng skill

1. Hỏi "What skills are available?" xem skill có trong danh sách không.
2. Không có thì gõ `/reload-skills`, rồi kiểm tra lại đường dẫn. Lỗi hay gặp là thừa một lớp thư mục.
3. Có trong danh sách mà Claude không tự dùng: gọi thẳng bằng `/tên-skill`, hoặc sửa `description` cho gần với cách bạn hay hỏi.
4. Ngược lại, nếu skill tự chạy khi bạn không muốn, thêm `disable-model-invocation: true` vào phần đầu file. Khi đó nó chỉ chạy khi bạn gọi.

Đọc thêm: [Skills](https://code.claude.com/docs/en/skills) trong tài liệu Claude Code (tiếng Anh).
