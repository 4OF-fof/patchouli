import { type Item, newerFirst } from './library'
import type { Sort } from './prefs'

export const sorter = (sort: Sort, kindOf: (it: Item) => string) =>
  sort === 'name'
    ? (a: Item, b: Item) => a.name.localeCompare(b.name, 'ja')
    : sort === 'kind'
      ? (a: Item, b: Item) =>
          Number(b.note) - Number(a.note) || kindOf(a).localeCompare(kindOf(b), 'ja') || newerFirst(a, b)
      : newerFirst
