import { type CoverPart, type Library, dueLabel } from '../../model/library'

/** 「10 月 31 日」の形の日付。date は YYYY-MM-DD */
export const dayLabel = (date: string) => {
  const t = new Date(date + 'T12:00')
  return `${t.getMonth() + 1} 月 ${t.getDate()} 日`
}

/** 未完了のタスクのうち、最も近い期日。 */
export function nextDue(lib: Library, cover: CoverPart[]) {
  const dates = cover.flatMap((c) =>
    c.type === 'todo' ? c.items.flatMap((x) => (!x.done && x.due ? [x.due] : [])) : [],
  )
  const date = dates.toSorted()[0]
  if (!date) return undefined
  const { left, late } = dueLabel(lib, date)
  return { date, label: dayLabel(date), left, late }
}

/** タスクの件数。タスクのカードがなければ undefined */
export function taskCount(cover: CoverPart[]) {
  const todos = cover.flatMap((c) => (c.type === 'todo' ? c.items : []))
  return cover.some((c) => c.type === 'todo')
    ? { done: todos.filter((x) => x.done).length, total: todos.length }
    : undefined
}
