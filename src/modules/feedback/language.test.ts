import { describe, expect, it } from "vitest";
import { abusiveWords } from "../../shared/abusive-words";

describe("abusive words", () => {
  it("finds them in Vietnamese and English, stretched, in capitals or decomposed", () => {
    for (const text of [
      "đm web lag",
      "Đ.M web",
      "địt mẹ".normalize("NFD"),
      "FUUUUCK this",
      "du ma web",
    ])
      expect(abusiveWords(text), text).not.toEqual([]);
  });
  it("leaves harsh criticism and look-alike words alone", () => {
    for (const text of [
      "Trang web quá chậm, giao diện xấu và rối, thật sự tệ!",
      "Doi ngon ngu xong thi mat lon menu, DM cho minh nhe",
      "Buổi sáng mở đĩa nhạc, đụng nút là mất hình lon nước",
      "Ảnh con chó của mình không tải lên được",
      "The layout is terrible and search is useless",
    ])
      expect(abusiveWords(text), text).toEqual([]);
  });
});
