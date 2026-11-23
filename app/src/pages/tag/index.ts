import { type Page, definePage, str } from '../../shell/page'
import { TagPage } from './TagPage'

export interface TagView {
  s: 'tag'
  tag: string
}

export const tagPage: Page<TagView> = definePage({
  kind: 'tag',
  label: (v) => `# ${v.tag}`,
  icon: () => 'hash',
  restore: (x) => {
    const tag = str(x.tag)
    return tag ? { s: 'tag', tag } : undefined
  },
  component: TagPage,
})
