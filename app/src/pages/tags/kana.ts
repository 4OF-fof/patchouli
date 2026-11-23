/** 索引の段。その他は該当するタグがあるときだけ出す */
export const LETTERS = ['あ', 'か', 'さ', 'た', 'な', 'は', 'ま', 'や', 'ら', 'わ', '漢字', 'A–Z', 'その他'] as const

export type Letter = (typeof LETTERS)[number]

// 各行の先頭のひらがな。ひらがなは行ごとに続いて並ぶため、どの先頭より後ろかで行が決まる
const ROWS: [string, Letter][] = [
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
const HAN = /[\p{Script=Han}々]/u
const LATIN = /[A-Za-z0-9]/

/** タグの名前の先頭の文字で、索引の段を決める。 */
export function letterOf(tag: string): Letter {
  const cp = tag.normalize('NFKC').codePointAt(0) ?? 0
  const first = String.fromCodePoint(cp)
  const c = KATAKANA.test(first) ? String.fromCodePoint(cp - 0x60) : first
  if (c === 'ゔ') return 'あ'
  if (c === 'ゕ' || c === 'ゖ') return 'か'
  if (HIRAGANA.test(c)) return ROWS.findLast(([start]) => c >= start)?.[1] ?? 'あ'
  if (HAN.test(c)) return '漢字'
  if (LATIN.test(c)) return 'A–Z'
  return 'その他'
}
