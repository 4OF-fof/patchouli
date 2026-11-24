export const PINNED = 'ピン留め'
export const OTHER = 'その他'

const ALPHABET = Array.from({ length: 26 }, (_, i) => String.fromCodePoint(0x41 + i))
const KANA = ['あ', 'か', 'さ', 'た', 'な', 'は', 'ま', 'や', 'ら', 'わ']

/** 索引の段。ピン留めとその他は該当するタグがあるときだけ出す */
export const LETTERS = [PINNED, ...ALPHABET, ...KANA, OTHER]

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

/** タグの名前の先頭の文字で、索引の段を決める。漢字・数字・記号はその他 */
export function letterOf(tag: string): string {
  const cp = tag.normalize('NFKC').codePointAt(0) ?? 0
  const first = String.fromCodePoint(cp)
  const c = KATAKANA.test(first) ? String.fromCodePoint(cp - 0x60) : first
  if (c === 'ゔ') return 'あ'
  if (c === 'ゕ' || c === 'ゖ') return 'か'
  if (HIRAGANA.test(c)) return ROWS.findLast(([start]) => c >= start)?.[1] ?? 'あ'
  if (LATIN.test(c)) return c.toUpperCase()
  return OTHER
}
