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
    create: (p) => op('items.create', p),
    files: (p) => op('items.files', p),
    readFile: (p) => op('items.readFile', p),
    readText: (p) => op('items.readText', p),
    writeFile: (p) => op('items.writeFile', p),
    removeFile: (p) => op('items.removeFile', p),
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
  folders: {
    list: (p = {}) => op('folders.list', p),
    create: (p) => op('folders.create', p),
    rename: (p) => op('folders.rename', p),
    delete: (p) => op('folders.delete', p),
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

/** value を 1 回だけ非同期に渡す watch。 */
const once =
  <T>(value: T) =>
  (fn: (v: T) => void) => {
    let live = true
    queueMicrotask(() => live && fn(value))
    return () => {
      live = false
    }
  }

/** 設定と残した値を持てないときに、プラグインの画面に渡す窓口。 */
export const NO_OWN: OwnApi = {
  ...NO_OPS,
  settings: async () => ({}),
  watchSettings: once({}),
  setSetting: async () => {},
  getData: async () => undefined,
  watchData: (_, fn) => once(undefined)(fn),
  setData: async () => {},
  setPlaying: () => {},
  shown: () => true,
  onShownChange: () => () => {},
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

/** フォルダの素材と拡張フォルダの作成と、フォルダの素材の中の読み書きを、プラグインの自分の種類（<プラグイン ID>/<名前>）だけに絞る。 */
export const ownedOps = (ops: Ops, plugin: string): Ops => {
  const mine = (type: string) => {
    if (!type.startsWith(`${plugin}/`)) throw new Error(`種類「${type}」は、このプラグインの種類ではありません`)
  }
  const inside = async (id: string) => mine((await ops.items.get({ id })).ext)
  const { items, folders } = ops
  return {
    ...ops,
    folders: {
      ...folders,
      create: async (p) => {
        if (p.type !== undefined) mine(p.type)
        return folders.create(p)
      },
    },
    items: {
      ...items,
      create: async (p) => {
        mine(p.type)
        return items.create(p)
      },
      files: async (p) => {
        await inside(p.id)
        return items.files(p)
      },
      readFile: async (p) => {
        await inside(p.id)
        return items.readFile(p)
      },
      readText: async (p) => {
        await inside(p.id)
        return items.readText(p)
      },
      writeFile: async (p) => {
        await inside(p.id)
        return items.writeFile(p)
      },
      removeFile: async (p) => {
        await inside(p.id)
        return items.removeFile(p)
      },
    },
  }
}
