import { type Page, definePage, str } from '../../shell/page'
import { ProjectPage } from './ProjectPage'

export interface ProjectView {
  s: 'project'
  name: string
  editing?: boolean
}

export const projectPage: Page<ProjectView> = definePage({
  kind: 'project',
  label: (v) => v.name,
  icon: () => 'project',
  save: (v) => ({ s: 'project', name: v.name }),
  restore: (x, { lib }) => {
    const name = str(x.name)
    return name && lib().projectBy.has(name) ? { s: 'project', name } : undefined
  },
  component: ProjectPage,
})
