import { type Item, type Library, type Place, ROOT, placeOf } from '../../model/library'
import type { IconName } from '../../ui/Icon/Icon'
import type { MenuEntry } from '../../ui/Menu/Menu'

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'ja')

/** 項目がすべて同じ所属なら、その所属。 */
export const commonPlace = (items: Item[]): Place | undefined => {
  const [a, ...rest] = items
  return a && rest.every((b) => b.project === a.project && b.group === a.group) ? placeOf(a) : undefined
}

/** 所属を変更するメニューの項目。中にフォルダがあれば、サブメニューの先頭でその場所自体を選べるようにする。 */
export function placeMenu(lib: Library, current: Place | undefined, onPick: (to: Place) => void): MenuEntry[] {
  const same = (p: Place) => !!current && current.project === p.project && current.group === p.group
  const entry = (label: string, icon: IconName, to: Place, kids: MenuEntry[]): MenuEntry => {
    const here = { label, icon, checked: same(to) || undefined, onSelect: () => onPick(to) }
    return kids.length ? { label, icon, items: [{ ...here, label: `「${label}」に移動` }, 'separator', ...kids] } : here
  }
  const folders = (project: string | null, parent: string | null): MenuEntry[] =>
    lib.groups
      .filter((g) => g.project === project && g.parent === parent)
      .toSorted(byName)
      .map((g) => entry(g.name, 'folder', { project, group: g.id }, folders(project, g.id)))
  return [
    entry('所属なし', 'box', ROOT, folders(null, null)),
    'separator',
    ...lib.projects
      .toSorted(byName)
      .map((p) => entry(p.name, 'project', { project: p.name, group: null }, folders(p.name, null))),
  ]
}
