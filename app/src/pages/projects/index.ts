import { type Page, definePage } from '../../shell/page'
import { ProjectsPage } from './ProjectsPage'

export interface ProjectsView {
  s: 'plist'
}

export const projectsPage: Page<ProjectsView> = definePage({
  kind: 'plist',
  label: () => 'プロジェクト一覧',
  icon: () => 'project',
  restore: () => ({ s: 'plist' }),
  component: ProjectsPage,
})
