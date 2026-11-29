/* スクリプトの API の、ライブラリを操作する口。名前は src-tauri/core/src/ops/list.rs の method を . で分けた階層にする。 */
import type { Ops, OwnApi, PageApi } from '../../plugins/sdk'

/** コアの操作を呼ぶ。戻り値の形は呼ぶ側が決める。 */
export type OpCall = <T>(method: string, params: object) => Promise<T>

export const opsOf = (op: OpCall): Ops => ({
  library: {
    info: () => op('library.info', {}),
  },
  items: {
    list: (p = {}) => op('items.list', p),
    get: (p) => op('items.get', p),
    import: (p) => op('items.import', p),
    importUrl: (p) => op('items.importUrl', p),
    addLink: (p) => op('items.addLink', p),
    importData: (p) => op('items.importData', p),
    replace: (p) => op('items.replace', p),
    update: (p) => op('items.update', p),
    setTags: (p) => op('items.setTags', p),
    rename: (p) => op('items.rename', p),
    move: (p) => op('items.move', p),
    delete: (p) => op('items.delete', p),
  },
  notes: {
    read: (p) => op('notes.read', p),
    create: (p) => op('notes.create', p),
    write: (p) => op('notes.write', p),
    append: (p) => op('notes.append', p),
  },
  tags: {
    list: () => op('tags.list', {}),
    rename: (p) => op('tags.rename', p),
  },
  projects: {
    list: () => op('projects.list', {}),
    create: (p) => op('projects.create', p),
    rename: (p) => op('projects.rename', p),
    delete: (p) => op('projects.delete', p),
  },
  groups: {
    create: (p) => op('groups.create', p),
  },
  folders: {
    list: (p = {}) => op('folders.list', p),
    create: (p) => op('folders.create', p),
    rename: (p) => op('folders.rename', p),
    delete: (p) => op('folders.delete', p),
    files: (p) => op('folders.files', p),
    read: (p) => op('folders.read', p),
    readText: (p) => op('folders.readText', p),
    write: (p) => op('folders.write', p),
    remove: (p) => op('folders.remove', p),
    setCover: (p) => op('folders.setCover', p),
  },
  search: {
    content: (p) => op('search.content', p),
    embed: (p) => op('search.embed', p),
  },
  export: {
    clipboard: (p) => op('export.clipboard', p),
    file: (p) => op('export.file', p),
  },
  app: {
    show: (p = {}) => op('app.show', p),
    quit: () => op('app.quit', {}),
  },
})

/** ライブラリを操作できない環境（見本・Storybook）の窓口。 */
export const NO_OPS = opsOf(() => Promise.reject(new Error('この環境ではライブラリを操作できません')))

/** 設定と残した値を持てないときに、プラグインの画面に渡す窓口。 */
export const NO_OWN: OwnApi = {
  ...NO_OPS,
  settings: async () => ({}),
  setSetting: async () => {},
  getData: async () => undefined,
  setData: async () => {},
}

const noWasm = () => Promise.reject(new Error('この環境では plugin.wasm を呼び出せません'))

/** page の WASM を呼べない環境（見本・Storybook）の窓口。 */
export const NO_PAGE: Pick<PageApi, 'call' | 'jobs' | 'models'> = {
  call: noWasm,
  jobs: {
    start: noWasm,
    stop: noWasm,
    list: async () => [],
    onChange: () => () => {},
  },
  models: {
    state: async () => ({ files: [], need: 0, downloading: false }),
    download: noWasm,
    cancel: async () => {},
    onChange: () => () => {},
  },
}
