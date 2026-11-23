import { fold } from '../../../model/search'
import type { IconName } from '../../../ui/Icon/Icon'

export type SlashAction =
  | { type: 'heading'; level: number }
  | { type: 'bullets' | 'numbers' | 'tasks' | 'quote' | 'code' | 'table' | 'rule' | 'link' | 'embed' }
  /** text をブロックとして入れる。$0 の位置にカーソルを置く。 */
  | { type: 'insert'; text: string }

export interface SlashItem {
  label: string
  icon: IconName
  keys: string
  action: SlashAction
}

const BLOCKS: SlashItem[] = [
  { label: '見出し 1', icon: 'h1', keys: 'h1 heading midashi みだし', action: { type: 'heading', level: 1 } },
  { label: '見出し 2', icon: 'h2', keys: 'h2 heading midashi みだし', action: { type: 'heading', level: 2 } },
  { label: '見出し 3', icon: 'h3', keys: 'h3 heading midashi みだし', action: { type: 'heading', level: 3 } },
  { label: '箇条書き', icon: 'bullets', keys: 'list bullet ul kajou かじょうがき', action: { type: 'bullets' } },
  { label: '番号付きリスト', icon: 'numbers', keys: 'list number ol bangou ばんごう', action: { type: 'numbers' } },
  { label: 'チェックリスト', icon: 'tasks', keys: 'todo task check', action: { type: 'tasks' } },
  { label: '引用', icon: 'quote', keys: 'quote blockquote inyou いんよう', action: { type: 'quote' } },
  { label: 'コード', icon: 'codeBlock', keys: 'code block ko-do', action: { type: 'code' } },
  { label: '表', icon: 'table', keys: 'table hyou ひょう', action: { type: 'table' } },
  { label: '区切り線', icon: 'rule', keys: 'hr rule divider line くぎりせん', action: { type: 'rule' } },
]

const REFS: SlashItem[] = [
  { label: 'リンク', icon: 'link', keys: 'link rinku', action: { type: 'link' } },
  {
    label: '素材を埋め込み',
    icon: 'image',
    keys: 'embed image video audio umekomi うめこみ そざい',
    action: { type: 'embed' },
  },
]

/**
 * / のメニューの項目。plugins は、プラグイン（コア機能を含む）が足す項目で、ブロックとリンクのあいだに並べる。
 * 検索と同じように表記をそろえて比べるので、変換中の読みがなやカタカナでも一致する。
 */
export const slashMatches = (q: string, plugins: SlashItem[] = []) => {
  const all = [...BLOCKS, ...plugins, ...REFS]
  const t = fold(q.trim())
  return t ? all.filter((i) => fold(i.label).includes(t) || fold(i.keys).includes(t)) : all
}
