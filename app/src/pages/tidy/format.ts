import { daysBefore, touchedLabel } from '../../model/library'

/** 確度（0〜1）を百分率の整数にする */
export const pct = (p: number) => Math.round(p * 100)

/** 提案した時刻。今日なら時刻だけを出す */
export function timeOf(today: Date, at: number) {
  const t = new Date(at)
  if (daysBefore(today, t) > 0) return touchedLabel(today, t)
  return `${t.getHours()}`.padStart(2, '0') + ':' + `${t.getMinutes()}`.padStart(2, '0')
}

/** 提案元の表示名 */
export const byLabel = (by: string) => (by === 'ai' ? 'AI' : `プラグイン「${by}」`)
