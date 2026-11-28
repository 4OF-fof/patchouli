import { type Condition, conditionOf } from './condition'

/** 素材の一覧の絞り込みの条件に名前を付けて保存したもの。id は名前を変えても変わらない */
export interface SmartFolder {
  id: string
  name: string
  filter: Condition
}

export const newSmartFolderId = () => crypto.randomUUID().replaceAll('-', '').slice(0, 12)

export function newSmartFolderName(folders: readonly SmartFolder[]) {
  const base = '新しいスマートフォルダ'
  const used = new Set(folders.map((f) => f.name))
  let name = base
  for (let n = 2; used.has(name); n++) name = `${base} ${n}`
  return name
}

/** ファイルから読んだスマートフォルダ。id と名前のないものと、同じ id の 2 つめ以降は捨てる */
export function smartFoldersOf(x: unknown): SmartFolder[] {
  const seen = new Set<string>()
  return (Array.isArray(x) ? x : []).flatMap((f): SmartFolder[] => {
    if (typeof f !== 'object' || f === null) return []
    const { id, name, filter } = f as Record<string, unknown>
    if (typeof id !== 'string' || !id || typeof name !== 'string' || seen.has(id)) return []
    seen.add(id)
    return [{ id, name, filter: conditionOf(filter) }]
  })
}
