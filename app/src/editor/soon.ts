import type { TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

type Run = (view: EditorView) => void

const queued = new WeakMap<EditorView, Set<Run>>()

/**
 * エディタの更新が終わってから run を呼ぶ。更新の途中（ViewPlugin の update や updateListener）からは dispatch できず、フォーカスも動かせないため。
 * 同じ view で同じ run がもう待っていれば 1 回にまとめる。
 */
export function afterUpdate(view: EditorView, run: Run) {
  let runs = queued.get(view)
  if (runs?.has(run)) return
  if (!runs) queued.set(view, (runs = new Set()))
  runs.add(run)
  queueMicrotask(() => {
    runs.delete(run)
    run(view)
  })
}

/** いまの本文に対して作った spec を、更新が終わってから送る。それまでに本文が変わっていたら送らない。送ったかを返す。 */
export function dispatchSoon(view: EditorView, spec: TransactionSpec) {
  const { doc } = view.state
  return new Promise<boolean>((done) =>
    afterUpdate(view, (v) => {
      const same = v.state.doc === doc
      if (same) v.dispatch(spec)
      done(same)
    }),
  )
}
