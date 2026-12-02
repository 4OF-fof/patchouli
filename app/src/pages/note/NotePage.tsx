import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js'
import { useBackend, useBackground, useEdits, useLibrary, useNav, useNotify, usePlugins } from '../../app/services'
import { menuBelow, useItemMenu } from '../../media/Thumb/Thumb'
import { NoteEditor, type NoteEditorApi } from '../../editor/NoteEditor'
import { fileSafe, headingsOf, placeOf } from '../../model/library'
import { persist } from '../../model/persist'
import { prefs, setPrefs } from '../../model/prefs'
import { urlEmbedOf } from '../../editor/embed'
import { useActions } from '../../shell/actions'
import { PageBar } from '@patchouli/frame'
import { usePage } from '../../shell/page'
import type { OpenIn } from '../../shell/tabs/newTab'
import { IconButton, Slide, requestFrame, useHost, useShown } from '@patchouli/ui'
import { NameField } from '../item/fields'
import { NoteInfo } from './NoteInfo'
import { Related } from './Related'
import { Toc } from './Toc'
import type { NoteView } from '.'
import styles from './NotePage.module.css'

/** 開いたノートの本文の、ファイルとの合わせ方。 */
interface Doc {
  id: string
  /** ファイルと合っている本文。保存するときに、最後に読んだ本文として送る。 */
  base: string
  /** 編集欄の最新の本文。編集欄を閉じたあとはこれを送る。 */
  text: string
  /** 最後に読んだか合わせたときの更新日時。違えばアプリの外で書き換わっている。 */
  mtime?: number
  editor?: NoteEditorApi
  queued: boolean
}

const infoShown = () => prefs().noteInfo
const toggleInfo = () => setPrefs({ noteInfo: !infoShown() })

/** ノート。本文の上に名前、末尾に関連を置き、右端の線から目次を開く。 */
export function NotePage(props: { view: NoteView }) {
  const page = usePage()
  const backend = useBackend()
  const { lib } = useLibrary()
  const nav = useNav()
  const edits = useEdits()
  const plugins = usePlugins()
  const background = useBackground()
  const { importFiles } = background
  const notice = useNotify()
  const itemMenu = useItemMenu()
  const id = () => props.view.id
  const note = () => lib().byId.get(id())
  const pinned = () => lib().pins.includes(id())
  createEffect(id, (i) => background.openItem?.(i))

  // 本文は開いたときに読む。読み終えるまでは、前のノートの本文を書き込まないよう編集欄を出さない
  const [doc, setDoc] = createSignal<Doc>()
  const [text, setText] = createSignal('')
  createEffect(id, (i) => {
    let live = true
    const mtime = note()?.mtime
    void backend.noteBody(i).then((t) => {
      if (!live) return
      setText(t)
      setDoc({ id: i, base: t, text: t, mtime, queued: false })
    }, notice.failLoad)
    return () => {
      live = false
    }
  })
  const current = () => {
    const d = doc()
    return d?.id === id() ? d : undefined
  }
  const [saving, setSaving] = createSignal(0)
  const [failed, setFailed] = createSignal(false)
  // 保存は順に流し、流すときの編集欄の本文を送る。返ってきたほかからの変更は、そのあとの入力の上に重ねる
  const sync = (d: Doc) => {
    if (d.queued) return
    d.queued = true
    setSaving((n) => n + 1)
    persist(
      async () => {
        try {
          d.queued = false
          const sent = d.editor?.mark() ?? d.text
          const r = await edits.syncNote(d.id, d.base, sent)
          d.base = r.body
          if (r.item) d.mtime = r.item.mtime
          d.editor?.merge(r.changes)
          d.text = d.editor?.text() ?? r.body
          if (doc() === d) setText(d.text)
          setFailed(false)
        } finally {
          setSaving((n) => n - 1)
        }
      },
      (e) => {
        setFailed(true)
        notice.fail(e)
      },
    )
  }
  // アプリの外で書き換わったら、編集中の内容と合わせる。保存中は自分の書き込みでも一覧の更新日時が変わるので、保存を終えてから比べる
  createEffect(
    () => (saving() ? undefined : note()?.mtime),
    (m) => {
      const d = current()
      if (d && m !== undefined && m !== d.mtime) sync(d)
    },
    { defer: true },
  )
  const body = () => (current() ? text() : '')
  const headings = createMemo(() => headingsOf(body()))
  const status = () => (saving() ? '保存しています' : failed() ? '保存に失敗しました' : '保存済み')

  // 本文を書き換えたノートから離れたら（ほかのノートに移ったときや、タブが見えなくなったとき）知らせる
  let edited: string | undefined
  const leave = () => {
    const i = edited
    edited = undefined
    if (i) edits.noteLeft?.(i)
  }
  createEffect(id, leave, { defer: true })
  createEffect(
    useShown(),
    (s) => {
      if (!s) leave()
    },
    { defer: true },
  )
  onCleanup(leave)

  let editor: NoteEditorApi | undefined
  // ファイルのドロップと取り込みは、タブで開いているエディタに入れる
  const register = (api: NoteEditorApi | undefined) => {
    editor = api
    const t = page.tab
    if (!t) return
    if (api) background.editors.set(t.id, api)
    else background.editors.delete(t.id)
  }
  onCleanup(() => register(undefined))

  const [head, setHead] = createSignal(-1)
  const host = useHost()
  let frame: (() => void) | undefined
  const track = () => {
    frame?.()
    frame = requestFrame(host().doc, () => setHead(editor?.headingAt() ?? -1))
  }
  createEffect(headings, track)
  onCleanup(() => frame?.())

  let title: HTMLInputElement | undefined
  const rename = () => {
    title?.focus()
    title?.select()
  }
  useActions(() => [
    { id: 'info', label: '情報を表示 / 非表示', keys: 'I', run: toggleInfo },
    { id: 'rename', label: '名前を変更', keys: 'F2', enabled: () => !!note(), run: rename },
  ])
  const openRef = (ref: string, o?: OpenIn) => {
    const v = nav.itemView(ref)
    if (v) page.open(v, o)
  }

  return (
    <div class={styles.root}>
      <PageBar
        meta={
          <IconButton
            icon="pin"
            label={pinned() ? 'ピン留めを解除' : 'ピン留め'}
            pressed={pinned()}
            fill
            onClick={() => edits.togglePin(id())}
          />
        }
      >
        <Show when={current()}>
          <span class={styles.status} role="status">
            {status()}
          </span>
        </Show>
        <IconButton icon="info" label="情報を表示" keys="I" pressed={infoShown()} onClick={toggleInfo} />
        <IconButton
          icon="more"
          label="その他"
          aria-haspopup="menu"
          onClick={(e) => itemMenu?.open(id(), menuBelow(e))}
        />
      </PageBar>
      <Show when={note()}>
        {(n) => (
          <>
            <div class={styles.main}>
              <div class={styles.scroll} onScroll={track}>
                <article class={styles.doc}>
                  <NameField
                    class={styles.title}
                    target={n().id}
                    value={n().name}
                    clean={fileSafe}
                    onChange={(name) => edits.renameItem(n().id, name)}
                    onEnter={() => editor?.focus()}
                    ref={(el) => (title = el)}
                  />
                  <Show when={current()} keyed>
                    {(d) => {
                      onCleanup(() => (d.editor = undefined))
                      return (
                        <NoteEditor
                          lib={lib()}
                          noteId={d.id}
                          place={placeOf(n())}
                          value={d.base}
                          search={backend.search}
                          onChange={(md) => {
                            edited = d.id
                            d.text = md
                            if (doc() === d) setText(md)
                            sync(d)
                          }}
                          onOpenRef={openRef}
                          onCreateNote={(name) => edits.addNote(name, placeOf(n()))}
                          embedOf={plugins.embedOf}
                          urlEmbedOf={(url, image) => urlEmbedOf(url, plugins.embedHost(), image)}
                          urlPreviewOf={plugins.urlPreviewOf}
                          syntax={plugins.noteSyntax()}
                          onOpenPage={(url, o) => page.open({ s: 'web', url }, o)}
                          onImport={importFiles && ((files) => importFiles(files, placeOf(n())))}
                          ref={(api) => {
                            d.editor = api
                            register(api)
                            track()
                          }}
                        />
                      )
                    }}
                  </Show>
                  <Show when={current()}>
                    <Related
                      note={n()}
                      body={body()}
                      onOpen={(it, o) => openRef(it.id, o)}
                      onAddLink={(it) => editor?.appendLink(it)}
                    />
                  </Show>
                </article>
              </div>
              <Toc headings={headings()} current={head()} onSelect={(i) => editor?.scrollToHeading(i)} />
            </div>
            <Slide open={infoShown()} from="right">
              <NoteInfo item={n()} onClose={toggleInfo} />
            </Slide>
          </>
        )}
      </Show>
    </div>
  )
}
