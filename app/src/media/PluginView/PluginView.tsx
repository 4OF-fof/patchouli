import { Show, createEffect, createSignal, onSettled } from 'solid-js'
import type { CodeApi, CodeModule, InspectApi, LinkApi, ScreenApi } from '../../../plugins/sdk'
import type { UiApi, UiModule } from '../../plugins/ui'
import { Menu, isElement } from '@patchouli/ui'
import { message } from '../../model/busy'
import { type Place, type ScriptDraw, useScript } from './script'
import styles from './PluginView.module.css'

export type PluginViewProps = {
  url: string
  /** 描く関数。詳細は mount、ノートの埋め込みは embed */
  draw?: 'mount' | 'embed'
  class?: string
  /** 読み込めたとき。読めなかったときも呼ぶ */
  onReady?: () => void
  /** mount が false を返したとき。 */
  onDecline?: () => void
} & (
  | { api: UiApi; link?: false; screen?: undefined; code?: undefined; inspect?: false }
  /** links の関数で、URL を描く */
  | { api: LinkApi; link: true; screen?: undefined; code?: undefined; inspect?: false }
  /** screens の mount で、画面を描く */
  | { api: ScreenApi; link?: false; screen: string; code?: undefined; inspect?: false }
  /** code の render で、ノートのコードブロックを描く。api.source が変わると update を呼ぶ */
  | { api: CodeApi; link?: false; screen?: undefined; code: string; inspect?: false }
  /** inspect の mount で、詳細欄の節を描く */
  | { api: InspectApi; link?: false; screen?: undefined; code?: undefined; inspect: true }
)

/** 素の select が一覧を開くキー。 */
const OPEN_KEYS = new Set([' ', 'Enter', 'F4'])

const optionsOf = (s: HTMLSelectElement) =>
  [...s.options].filter((o) => !o.disabled && !o.hidden).map((o) => ({ value: o.value, label: o.label }))

export function PluginView(props: PluginViewProps) {
  let root!: HTMLDivElement
  let el!: HTMLDivElement
  const [error, setError] = createSignal<string>()
  // プラグインが描いた素の select は、OS の一覧の代わりに本体の一覧で開く。値と input・change は素の select と同じに扱う
  const [picking, setPicking] = createSignal<HTMLSelectElement>()
  const selectOf = (t: EventTarget | null) => {
    const s = isElement(t) ? t.closest('select') : null
    return s && el.contains(s) && !s.multiple && s.size <= 1 && !s.disabled ? s : undefined
  }
  // mousedown で開くと、続く pointerup が一覧の外側のクリックになって閉じる。開くのは click で行い、
  // 開いていた一覧は pointerup で閉じるため、その click では開き直さない
  let closing: HTMLSelectElement | undefined
  const onSelectDown = (e: MouseEvent) => {
    const s = e.button === 0 ? selectOf(e.target) : undefined
    if (!s) return
    e.preventDefault()
    s.focus()
    closing = picking() === s ? s : undefined
  }
  const onSelectClick = (e: MouseEvent) => {
    const s = e.button === 0 ? selectOf(e.target) : undefined
    if (!s) return
    e.preventDefault()
    setPicking(closing === s ? undefined : s)
    closing = undefined
  }
  const onSelectKey = (e: KeyboardEvent) => {
    const s = selectOf(e.target)
    const opens = OPEN_KEYS.has(e.key) || (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp'))
    if (!s || !opens) return
    e.preventDefault()
    setPicking(s)
  }
  const choose = (s: HTMLSelectElement, value: string) => {
    setPicking(undefined)
    s.focus()
    if (value === s.value) return
    s.value = value
    s.dispatchEvent(new Event('input', { bubbles: true }))
    s.dispatchEvent(new Event('change', { bubbles: true }))
  }
  onSettled(() => {
    root.addEventListener('mousedown', onSelectDown, true)
    root.addEventListener('click', onSelectClick, true)
    root.addEventListener('keydown', onSelectKey, true)
  })
  const [code, setCode] = createSignal<CodeModule>()
  /** 描く関数を選ぶ。ないときは、何がないかを知らせる */
  const drawOf = (mod: UiModule, place: Place): ScriptDraw => {
    const draw = props.draw ?? 'mount'
    const what = draw === 'mount' ? '詳細表示' : '埋め込み表示'
    if (props.code !== undefined) {
      const c = mod.code?.[props.code]
      if (!c) throw new Error(`コードブロックの関数（code.${props.code}.render）が見つかりません`)
      setCode(() => c)
      return (e) => c.render(e, place(props.api))
    }
    if (props.screen !== undefined) {
      const screen = mod.screens?.[props.screen]
      if (!screen) throw new Error(`画面の関数（screens.${props.screen}.mount）が見つかりません`)
      return (e) => screen.mount(e, place(props.api))
    }
    if (props.inspect) {
      const inspect = mod.inspect
      if (!inspect) throw new Error('詳細欄の関数（inspect.mount）が見つかりません')
      return (e) => inspect.mount(e, place(props.api))
    }
    if (props.link) {
      const fn = mod.links?.[draw]
      if (!fn) throw new Error(`URL の${what}の関数（links.${draw}）が見つかりません`)
      return (e) => fn(e, place(props.api))
    }
    const fn = mod[draw]
    if (!fn) throw new Error(`${what}の関数（${draw}）が見つかりません`)
    return (e) => fn(e, place(props.api))
  }
  const script = useScript({
    el: () => el,
    source: () => ({ url: props.url }),
    pick: (mod, _, place) => drawOf(mod, place),
    onDecline: () => props.onDecline?.(),
    onError: (e) => {
      setCode(undefined)
      setError(`プラグインの表示に失敗しました：${message(e)}`)
    },
    onSettle: () => props.onReady?.(),
  })
  const codeApi = () => (props.code !== undefined ? props.api : undefined)
  createEffect(
    () => codeApi()?.source,
    () => {
      const c = code()
      const api = codeApi()
      if (!c || !api) return
      if (c.update) script.run((e) => c.update?.(e, script.place(api)))
      else script.redraw((e) => c.render(e, script.place(api)))
    },
    { defer: true },
  )
  return (
    <div ref={root} class={`${styles.root} ${props.class ?? ''}`}>
      {/* 埋め込みは中身の高さで並べるので、本文のスクロールを止めないよう送る枠にしない */}
      <Show
        when={props.draw === 'embed' || props.code !== undefined || props.inspect}
        fallback={<div ref={el} class={[styles.mount, styles.scroll]} />}
      >
        <div ref={el} class={styles.mount} />
      </Show>
      <Show when={error()}>
        <p class={styles.error} role="alert">
          {error()}
        </p>
      </Show>
      <Show when={picking()} keyed>
        {(s) => (
          <Menu
            open
            anchor={s}
            align="start"
            label={s.getAttribute('aria-label') ?? s.labels?.[0]?.textContent ?? '選択肢'}
            items={optionsOf(s).map((o) => ({
              label: o.label,
              checked: o.value === s.value,
              onSelect: () => choose(s, o.value),
            }))}
            onClose={() => {
              if (picking() !== s) return
              setPicking(undefined)
              s.focus()
            }}
          />
        )}
      </Show>
    </div>
  )
}
