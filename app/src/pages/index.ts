import type { Page } from '../shell/page'
import { allPage } from './all'
import { archivePage } from './archive'
import { blankPage } from './blank'
import { assetPage } from './asset'
import { entryPage } from './entry'
import { folderPage } from './folder'
import { notePage } from './note'
import { collectionsPage } from './collections'
import { screenPage } from './screen'
import { settingsPage } from './settings'
import { smartPage } from './smart'
import { pluginPage, pluginsPage, toolPage } from './plugins'
import { tagPage } from './tag'
import { tagsPage } from './tags'
import { tidyPage } from './tidy'
import { trashPage } from './trash'
import { webPage } from './web'

/** 登録した page。キーは各 page の kind にそろえる */
export const PAGES = {
  all: allPage,
  blank: blankPage,
  clist: collectionsPage,
  smart: smartPage,
  tlist: tagsPage,
  tag: tagPage,
  note: notePage,
  asset: assetPage,
  archive: archivePage,
  entry: entryPage,
  folder: folderPage,
  tidy: tidyPage,
  trash: trashPage,
  web: webPage,
  screen: screenPage,
  settings: settingsPage,
  plugins: pluginsPage,
  plugin: pluginPage,
  tool: toolPage,
}

type ViewOf<P> = P extends Page<infer V> ? V : never

export type View = ViewOf<(typeof PAGES)[keyof typeof PAGES]>

export const pageOf = (v: View) => PAGES[v.s]
