---
title: Sửa prompt: mỗi lần chỉ đổi một chỗ
---

Kết quả sai, bạn viết lại cả prompt. Kết quả mới lại sai kiểu khác, và giờ bạn không biết chữ nào đã giúp. Làm chậm hơn một chút thường lại xong sớm hơn.

## 1. Gọi tên vấn đề trong một câu

"Dở quá" thì không biết sửa gì. "Email dài gấp đôi mức tôi cần" thì sửa được. Phần lớn vấn đề rơi vào một trong các loại sau:

| Bạn thấy                           | Có lẽ đang thiếu                       |
| ---------------------------------- | -------------------------------------- |
| Chung chung, viết cho ai cũng được | Bối cảnh: viết cho ai và để làm gì     |
| Đúng nội dung, sai dạng            | Dạng kết quả: độ dài, bố cục, ngôn ngữ |
| Đúng dạng, sai giọng               | Một ví dụ về giọng bạn muốn            |
| Bịa thông tin                      | Dữ kiện, và lời dặn khi thiếu dữ kiện  |
| Bỏ sót một phần yêu cầu            | Prompt đang ôm quá nhiều việc          |

## 2. Chạy lại đúng prompt cũ đã

Model không trả lời giống nhau mỗi lần. Hãy chạy hai, ba lần trước khi sửa. Lỗi chỉ hiện một lần trong ba lần thì là ngẫu nhiên. Lần nào cũng có thì nguyên nhân nằm ở prompt.

## 3. Đổi một chỗ

Chọn dòng khớp trong bảng và chỉ sửa đúng chỗ đó. Lấy ví dụ prompt này:

```text
Viết email cho khách về đơn hàng bị trễ.
```

Giả sử vấn đề là email đọc như thư mẫu. Thứ còn thiếu là bối cảnh:

```text
Viết email cho khách về đơn hàng bị trễ.

Đơn hẹn giao thứ Hai, nhưng thứ Năm mới tới. Đây là quà sinh nhật,
và sinh nhật là thứ Sáu. Chị ấy đã nhắn hỏi hai lần, nên câu đầu
tiên phải có ngày giao mới.
```

Nếu giờ email đã đúng ý nhưng dài quá, thêm một dòng về độ dài. Những chỗ khác để nguyên.

## 4. Nói điều bạn muốn, kèm lý do

"Đừng trang trọng quá" vẫn còn nhiều cách hiểu. "Viết như đang nhắn cho đồng nghiệp" thì chỉ còn một. Thêm một lý do ngắn cũng có ích: "chị ấy đọc trên điện thoại, nên viết dưới 80 từ" cho model biết giới hạn đó để làm gì.

## 5. Giữ lại các bản

Lưu mỗi prompt cạnh kết quả của nó, chỉ cần một file văn bản. Khi bản thứ tư tệ hơn bản thứ hai, bạn quay lại được, và đặt hai bản cạnh nhau là thấy thay đổi đó đã làm gì.

Với model ảnh và video, hãy giữ nguyên seed và các thông số khác nếu công cụ cho phép. Nếu không, một seed mới có thể trông như tác dụng của một chữ mới.

## Khi nào nên viết lại từ đầu

Nếu đã thêm năm lời sửa và prompt bắt đầu tự mâu thuẫn, hãy viết bản mới từ những gì bạn vừa rút ra. Đặt điều quan trọng nhất lên đầu và bỏ hết các chỗ chắp vá.

Đọc thêm: [Prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/be-clear-and-direct) của Anthropic (tiếng Anh).
