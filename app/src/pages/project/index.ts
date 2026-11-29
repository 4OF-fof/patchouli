import { type Page, definePage, str } from '../../shell/page'
import { ProjectPage } from './ProjectPage'

export interface ProjectView {
  s: 'project'
  id: string
  editing?: boolean
}

export const projectPage: Page<ProjectView> = definePage({
  kind: 'project',
  label: (v, { lib }) => lib().projectBy.get(v.id)?.name ?? 'プロジェクト',
  icon: () => 'project',
  save: (v) => ({ s: 'project', id: v.id }),
  restore: (x, { lib }) => {
    const id = str(x.id)
    return id && lib().projectBy.has(id) ? { s: 'project', id } : undefined
  },
  component: ProjectPage,
})
