import { createEffect, flush, onCleanup } from 'solid-js'

export interface CommitOptions {
  /** 確定している値。打っているあいだに変わっても欄は書き換えない */
  value: string
  /** 確定先の ID。変わったら打っていた値を捨てて、新しい value を出す。idle の欄は、前の確定先に確定してから出す */
  target?: string
  /**
   * value と違う値を確定したときに呼ぶ。1 行の欄は Enter と離れたときに確定する。
   * そのあと欄を value に合わせる。Promise を返すと、終わるまで確定した値を出しておく
   */
  onCommit: (value: string, target: string | undefined) => unknown
  /** 空にしたら確定せずに元に戻す */
  required?: boolean
  /** 確定する前に値を整える。1 行の欄は前後の空白を除いてから渡す */
  clean?: (value: string) => string
  /** 欄の文字が変わるたびに呼ぶ。打ったときと、value に合わせたとき */
  onText?: (text: string) => void
  /** 手が止まってからこの ms たったら確定する。片付くときにも確定し、Esc では元に戻さない */
  idle?: number
  /** 外の合図で確定する。確定する関数を渡して登録し、返す関数で外す */
  commitOn?: (commit: () => void) => () => void
  /** Enter で確定したあと。省くとフォーカスを外す。1 行の欄のみ */
  onEnter?: () => void
}

export const COMMIT_KEYS = [
  'value',
  'target',
  'onCommit',
  'required',
  'clean',
  'onText',
  'idle',
  'commitOn',
  'onEnter',
] as const satisfies readonly (keyof CommitOptions)[]

type Field = HTMLInputElement | HTMLTextAreaElement

const isThenable = (x: unknown): x is PromiseLike<unknown> =>
  typeof x === 'object' && x !== null && 'then' in x && typeof x.then === 'function'

/** 確定型の欄の動き。打っているあいだは value で書き換えず、確定したら欄を value に合わせる */
export function useCommit(o: CommitOptions, multiline: boolean) {
  let el: Field | undefined
  /** 欄に出した value。欄の文字がこれと違えば打っているところ */
  let shown = o.value
  /** 確定して、終わるのを待っている値。待っているあいだに次を確定したら、前の終わりは見ない */
  let waiting: { value: string } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  /** 最後に受け取った value と target */
  let last = { value: o.value, target: o.target }

  const show = (v: string) => {
    shown = v
    if (el && el.value !== v) el.value = v
    o.onText?.(v)
  }
  const read = (e: Field) => {
    const raw = multiline ? e.value : e.value.trim()
    return o.clean ? o.clean(raw) : raw
  }
  /** 欄の値を base と比べて確定する。sync なら、そのあと欄を value に合わせる */
  const commit = (sync: boolean, base = o.value, target = o.target) => {
    clearTimeout(timer)
    if (!el) return
    const v = read(el)
    if (v === waiting?.value) return
    if (v !== base && (v || !o.required)) {
      waiting = undefined
      const r = o.onCommit(v, target)
      if (isThenable(r)) {
        const mine = (waiting = { value: v })
        if (sync) show(v)
        const done = () => {
          if (waiting !== mine) return
          waiting = undefined
          flush()
          if (el?.value === v) show(o.value)
        }
        r.then(done, done)
        return
      }
      if (!sync) return
      flush()
    }
    if (sync && !waiting) show(o.value)
  }

  createEffect(
    () => ({ value: o.value, target: o.target }),
    (now, before) => {
      last = now
      if (!el) return
      if (before && now.target !== before.target) {
        if (o.idle !== undefined && el.value !== shown) commit(false, before.value, before.target)
        clearTimeout(timer)
        waiting = undefined
        show(now.value)
        return
      }
      if (waiting) return
      if (el.value === shown) show(now.value)
      else shown = now.value
    },
  )
  const off = o.commitOn?.(() => commit(false))
  onCleanup(() => {
    off?.()
    // 片付くときは値の元がもう消えていて value を読めないことがあるので、打ちかけのときだけ最後に受け取った値と比べて確定する
    if (o.idle !== undefined && el && el.value !== shown) commit(false, last.value, last.target)
    clearTimeout(timer)
    waiting = undefined
  })

  return {
    ref: (e: Field) => {
      el = e
      e.value = shown
    },
    onInput: (e: InputEvent & { currentTarget: Field }) => {
      o.onText?.(e.currentTarget.value)
      if (o.idle === undefined) return
      clearTimeout(timer)
      timer = setTimeout(() => commit(false), o.idle)
    },
    onKeyDown: (e: KeyboardEvent & { currentTarget: Field }) => {
      if (e.isComposing) return
      // 手が止まったら確定する欄は、Esc でも打った値を捨てない
      if (e.key === 'Escape' && o.idle === undefined) {
        e.preventDefault()
        e.stopPropagation()
        clearTimeout(timer)
        show(o.value)
        e.currentTarget.blur()
      } else if (e.key === 'Enter' && !multiline) {
        e.preventDefault()
        commit(true)
        if (o.onEnter) o.onEnter()
        else e.currentTarget.blur()
      }
    },
    onBlur: () => commit(true),
  }
}
