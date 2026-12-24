---
title: Prompt video AI: tám chi tiết để model bớt phải đoán
lang: vi
tags: prompt, video, veo
---

"Một cô gái đi trên phố" là một câu tả cảnh, chưa phải một prompt video. Cô ấy trông thế nào, phố nào, máy quay đứng ở đâu, có tiếng gì? Bạn không nói thì model tự chọn, và mỗi lần chạy lại chọn một kiểu.

Hướng dẫn viết prompt cho Veo của Google DeepMind liệt kê tám chi tiết. Các model video khác cũng đọc mô tả bằng lời, nên danh sách này là một điểm bắt đầu tốt dù bạn dùng model nào.

| Chi tiết               | Tự hỏi                                         | Ví dụ                                       |
| ---------------------- | ---------------------------------------------- | ------------------------------------------- |
| Khung hình và máy quay | Cận hay toàn cảnh? Máy đứng yên hay di chuyển? | cận cảnh, máy lùi chậm                      |
| Phong cách             | Giống phim, hoạt hình, đất sét?                | phim tài liệu, màu ấm                       |
| Ánh sáng               | Nguồn sáng từ đâu, gắt hay dịu?                | nắng sớm chiếu xiên qua hơi nước            |
| Nhân vật               | Tuổi, tóc, quần áo?                            | người phụ nữ ngoài 50, áo bà ba nâu, nón lá |
| Địa điểm               | Ở đâu, xung quanh có gì?                       | trên ghe ở chợ nổi, nhiều ghe phía sau      |
| Hành động              | Ai làm gì, theo thứ tự nào?                    | múc nước dùng vào tô, rồi ngẩng lên cười    |
| Lời thoại              | Ai nói câu gì?                                 | bà nói: "Ăn sáng chưa con?"                 |
| Âm thanh               | Nghe thấy gì?                                  | tiếng máy ghe xa, tiếng nước vỗ             |

## Ghép thành một prompt

```text
Cận cảnh, máy quay lùi chậm. Một người phụ nữ ngoài 50, mặc áo bà
ba nâu, đội nón lá, ngồi trên chiếc ghe gỗ ở chợ nổi, phía sau là
nhiều ghe chở trái cây. Bà múc nước dùng vào tô bún, rồi ngẩng lên
cười và nói: "Ăn sáng chưa con?"

Nắng sớm chiếu xiên qua hơi nước. Phong cách phim tài liệu, màu ấm.
Âm thanh: tiếng máy ghe ở xa, tiếng nước vỗ nhẹ vào mạn ghe.
```

## Vài điều nên nhớ

- **Clip ngắn thì ít việc thôi.** Với clip vài giây, một hoặc hai hành động là vừa. Nhiều cảnh thì tách thành nhiều clip.
- **Lời thoại để trong ngoặc kép**, và nói rõ ai đang nói.
- **Không phải model nào cũng tạo được tiếng.** Xem trang của model trước khi mất công tả âm thanh.
- **Tiếng Việt chưa ra đúng ý?** Thử cùng prompt đó bằng tiếng Anh rồi so hai bản.
- **Giữ nhân vật giống nhau giữa các clip:** chép nguyên đoạn tả nhân vật, đừng viết lại bằng lời khác. Nếu model nhận ảnh, dùng thêm một ảnh tham chiếu.

Muốn xem người khác viết thế nào, mở một video trên trang chủ Montakun và đọc prompt ngay bên cạnh kết quả.

Đọc thêm: [Veo prompt guide](https://deepmind.google/models/veo/prompt-guide/) của Google DeepMind (tiếng Anh).
