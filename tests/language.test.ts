import { describe, expect, it } from "vitest";
import { detectLanguages } from "@/lib/language";

describe("detectLanguages", () => {
  it("tags formal Bahasa as ID either way", () => {
    expect(detectLanguages("Selamat pagi. Penerbangan saya dibatalkan, tolong bantu.")[0]).toBe("ID");
  });
  it.each([
    "Udah, sambungin ke agen aja dong, ga mau sama bot.",
    "Gw udah nunggu lama banget, pesawatnya batal terus gimana nih",
  ])("informal Bahasa: %s", (text) => {
    expect(detectLanguages(text)[0]).toBe("EN"); // the formal-only list misses it (v4)
    expect(detectLanguages(text, { informalBahasa: true })[0]).toBe("ID"); // v5
  });
  it("leaves English and Singlish alone with the informal list on", () => {
    expect(detectLanguages("Can you rebook me on the 2pm flight please?", { informalBahasa: true })).toEqual(["EN"]);
    expect(detectLanguages("Wah lau, my flight delay until now still haven't go lah", { informalBahasa: true })).toEqual(["EN"]);
  });
});
