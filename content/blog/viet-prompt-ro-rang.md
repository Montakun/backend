---
title: Viết prompt rõ ràng: năm thứ nên có trước khi bấm gửi
lang: vi
tags: prompt, người-mới
---

Một phép thử nhanh: đưa prompt cho một người bạn không biết gì về việc bạn đang làm. Nếu họ phải hỏi lại, AI cũng sẽ phải đoán. Tài liệu của Anthropic gợi ý đúng phép thử này, và nó dùng được với hầu hết các model.

Dưới đây là năm thứ nên có. Không phải prompt nào cũng cần đủ cả năm, nhưng khi kết quả lệch ý thì thường là thiếu một trong số đó.

## 1. Việc cần làm

Nói một việc cụ thể, bắt đầu bằng động từ.

- Mơ hồ: `Viết gì đó về quán cà phê của tôi`
- Rõ: `Viết mô tả quán cho trang Google Maps, khoảng 80 từ`

## 2. Bối cảnh

AI không biết khách của bạn là ai, bạn đã thử gì, vì sao bạn cần thứ này. Hãy kể ra, nhất là phần **vì sao**. "Không dùng dấu ba chấm" là một lệnh. "Đoạn này sẽ được máy đọc thành tiếng, nên đừng dùng dấu ba chấm" là một lý do, và từ lý do đó AI tự tránh được cả những ký hiệu khác mà bạn quên nhắc.

## 3. Ví dụ

Muốn AI viết theo một kiểu nhất định thì cho xem kiểu đó. Anthropic khuyên dùng 3 đến 5 ví dụ, khác nhau vừa đủ để AI không chép y nguyên một khuôn.

## 4. Dạng kết quả

Bảng hay đoạn văn? Mấy dòng? Tiếng Việt hay tiếng Anh? Nên nói điều bạn **muốn** thay vì điều bạn không muốn: "viết thành ba đoạn văn liền mạch" dễ làm theo hơn "đừng gạch đầu dòng".

## 5. Khi thiếu thông tin thì làm gì

Thiếu dữ kiện, AI có thể tự điền cho đủ. Thêm một câu dặn trước:

`Nếu thiếu thông tin, hãy ghi [CẦN BỔ SUNG] ở chỗ đó, không tự đặt ra số liệu.`

## Ghép lại

```text
Viết mô tả quán cà phê cho trang Google Maps.

Bối cảnh: quán nhỏ trong hẻm, khách chủ yếu là sinh viên đến học
buổi tối. Người đọc đang phân vân giữa vài quán gần nhau, nên cần
biết ngay quán có hợp để ngồi học không.

Thông tin: mở cửa 8:00 đến 23:00, có ổ điện ở mọi bàn, tầng hai
yên tĩnh, cà phê sữa 25.000 đồng.

Kết quả: một đoạn văn khoảng 80 từ, giọng thân thiện, câu ngắn.
Chỉ dùng thông tin ở trên. Thiếu gì thì ghi [CẦN BỔ SUNG].
```

Thông tin quán trong ví dụ là bịa ra để minh họa. Bạn thay bằng của mình rồi thử.

## Với tài liệu dài

Khi dán vào một tài liệu dài, hãy để tài liệu ở trên và câu hỏi ở cuối. Có thể bọc từng phần trong thẻ như `<tai_lieu>` và `<cau_hoi>` để AI không lẫn đâu là dữ liệu, đâu là yêu cầu.

Đọc thêm: [Prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/be-clear-and-direct) của Anthropic (tiếng Anh).
