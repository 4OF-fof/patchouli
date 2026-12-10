export const PINNED = 'ピン留め'
export const OTHER = 'その他'
export const DIGITS = '0〜9'

const ALPHABET = Array.from({ length: 26 }, (_, i) => String.fromCodePoint(0x41 + i))
const KANA = ['あ', 'か', 'さ', 'た', 'な', 'は', 'ま', 'や', 'ら', 'わ']

/** 索引の段の並び。該当するタグがある段だけを出す */
export const LETTERS = [PINNED, ...ALPHABET, ...KANA, DIGITS, OTHER]

// 各行の先頭のひらがな。ひらがなは行ごとに続いて並ぶため、どの先頭より後ろかで行が決まる
const ROWS: [string, string][] = [
  ['ぁ', 'あ'],
  ['か', 'か'],
  ['さ', 'さ'],
  ['た', 'た'],
  ['な', 'な'],
  ['は', 'は'],
  ['ま', 'ま'],
  ['ゃ', 'や'],
  ['ら', 'ら'],
  ['ゎ', 'わ'],
]

const KATAKANA = /[ァ-ヶ]/
const HIRAGANA = /[ぁ-ゖ]/
const LATIN = /[A-Za-z]/
const DIGIT = /[0-9]/

/** タグの名前の先頭の文字で、索引の段を決める。数字は 0〜9 にまとめ、漢字・記号はその他 */
export function letterOf(tag: string): string {
  const cp = tag.normalize('NFKC').codePointAt(0) ?? 0
  const first = String.fromCodePoint(cp)
  const c = KATAKANA.test(first) ? String.fromCodePoint(cp - 0x60) : first
  if (c === 'ゔ') return 'あ'
  if (c === 'ゕ' || c === 'ゖ') return 'か'
  if (HIRAGANA.test(c)) return ROWS.findLast(([start]) => c >= start)?.[1] ?? 'あ'
  if (LATIN.test(c)) return c.toUpperCase()
  if (DIGIT.test(c)) return DIGITS
  return OTHER
}
