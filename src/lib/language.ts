/**
 * Lightweight, deterministic language tagging for the chat UI. Heuristic only: the
 * eval suite grades language with a judge model, not with this.
 */
const BAHASA = /\b(saya|kami|anda|bagaimana|macam mana|sekarang|penerbangan|dibatalkan|tolong|terima kasih|apa|boleh|nama belakang|kode|pilihan|jam|siang|ya|tidak|untuk|dengan|dan|voucher makan|kompensasi|tiket)\b/gi;
// Informal (Jakarta) Bahasa Indonesia: pronouns, negations and particles the formal list misses.
// Opt-in, so the UI tags and versions before v5 behave as they always have.
const BAHASA_INFORMAL = /\b(gue|gua|gw|aku|lu|lo|elo|kamu|nggak|ngga|enggak|gak|ga|udah|udh|aja|aje|dong|deh|sih|nih|banget|bgt|gimana|kenapa|kok|mau|bisa|tolongin|ama|sama|ngomong|ngobrol|pesawat|batal|dibatalin|kapan|lagi|terus|bukan)\b/gi;
// Colloquial particles common in regional English; they count as English.
const PARTICLES = /\b(lah|leh|lor|sia|meh|hor|wah lau|walao|can or not|alamak|aiyo|siao)\b/gi;
const ENGLISH = /\b(the|my|flight|please|you|is|and|to|what|can|i|we|booking|your|for)\b/gi;

export type LangTag = "EN" | "ZH" | "ID";

export function detectLanguages(text: string, options: { informalBahasa?: boolean } = {}): LangTag[] {
  const cjk = (text.match(/[一-鿿]/g) ?? []).length;
  const latinWords = (text.match(/[A-Za-z]{2,}/g) ?? []).length;
  const bahasa = (text.match(BAHASA) ?? []).length + (options.informalBahasa ? (text.match(BAHASA_INFORMAL) ?? []).length : 0);
  const particles = (text.match(PARTICLES) ?? []).length;
  const english = (text.match(ENGLISH) ?? []).length;
  const tags: LangTag[] = [];
  if (cjk >= 2) tags.push("ZH");
  if (bahasa >= 2 || (bahasa >= 1 && latinWords <= 6)) tags.push("ID");
  if (particles >= 1 || english >= 2 || (latinWords >= 4 && cjk === 0 && bahasa < 2)) tags.push("EN");
  return tags.length ? tags : ["EN"];
}
