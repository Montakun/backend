---
title: Cài một agent vào Claude Code trong năm phút
lang: vi
tags: agent, claude-code, hướng-dẫn
---

Trong Claude Code, agent phụ (subagent) là một trợ lý có phần việc riêng: người chuyên review code, người chuyên chạy test. Mỗi agent là một file Markdown, nên cài agent chỉ là đặt file đúng chỗ.

Bạn cần có sẵn Claude Code. Nếu chưa, làm theo [trang hướng dẫn chính thức](https://code.claude.com/docs/en/quickstart).

## Bước 1: chọn chỗ đặt file

| Thư mục                       | Dùng được ở đâu                                  |
| ----------------------------- | ------------------------------------------------ |
| `.claude/agents/` trong dự án | Chỉ dự án đó. Commit lên Git thì cả nhóm cùng có |
| `~/.claude/agents/`           | Mọi dự án trên máy bạn                           |

Nếu hai nơi có agent trùng tên, bản trong dự án được dùng.

## Bước 2: tạo file

Ví dụ dưới đây là một agent review code. Trong thư mục dự án, chạy:

```bash
mkdir -p .claude/agents
```

Rồi tạo file `.claude/agents/code-reviewer.md`:

```markdown
---
name: code-reviewer
description: Xem lại code vừa sửa, tìm lỗi và rủi ro bảo mật. Dùng sau khi sửa code xong.
tools: Read, Glob, Grep
model: sonnet
---

Bạn là người review code. Đọc các file được giao và những chỗ gọi tới
chúng, rồi liệt kê vấn đề theo mức độ nghiêm trọng.

Mỗi vấn đề gồm: file và dòng, chuyện gì sẽ hỏng, cách sửa ngắn gọn.
Không có vấn đề nào thì nói là không có.
```

Phần giữa hai dấu `---` là cấu hình:

- `name` và `description` là bắt buộc. Claude đọc `description` để biết khi nào nên giao việc, nên hãy viết rõ **khi nào dùng**.
- `tools` là những công cụ agent được phép dùng. Agent trên chỉ đọc, không sửa được file. Bỏ dòng này thì agent được dùng mọi công cụ dành cho agent phụ, nên với agent lấy từ người khác, bạn nên ghi rõ.
- `model` có thể là `sonnet`, `opus`, `haiku`... Bỏ trống thì thường là model bạn đang dùng.

Phần bên dưới là lời dặn cho agent.

Ngại viết tay? Nhờ Claude Code: "Tạo cho tôi một agent review code, lưu trong dự án này."

## Bước 3: gọi thử

Claude Code tự nhận file mới sau vài giây. Gõ:

```text
Dùng agent code-reviewer xem lại các file tôi vừa sửa
```

Bạn cũng có thể gõ `@` rồi chọn agent trong danh sách.

## Nếu không chạy

- **Claude không thấy agent:** kiểm tra file có đuôi `.md`, nằm đúng thư mục và có đủ `name`, `description`. Nếu đúng cả rồi, khởi động lại Claude Code.
- **Claude không tự giao việc:** sửa `description` cho cụ thể hơn, hoặc gọi thẳng tên agent.
- **Gõ `/agents` mà không thấy màn hình tạo agent:** ở các bản mới, lệnh này chỉ nhắc bạn nhờ Claude hoặc tự sửa file.

Đọc thêm: [Subagents](https://code.claude.com/docs/en/sub-agents) trong tài liệu Claude Code (tiếng Anh).
