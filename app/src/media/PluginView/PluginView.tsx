import { Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js'
import type { CodeApi, CodeModule, CoverApi, InspectApi, LinkApi, Mounted, ScreenApi } from '../../../plugins/sdk'
import { type UiApi, holdStyle, loadUi, scriptFailed } from '../../plugins/ui'
import { onFailureIn } from '../../plugins/shared'
import { Menu, useHost } from '@patchouli/ui'
import { message } from '../../model/busy'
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
  | { api: UiApi; link?: false; screen?: undefined; code?: undefined; cover?: undefined; inspect?: false }
  /** links の関数で、URL を描く */
  | { api: LinkApi; link: true; screen?: undefined; code?: undefined; cover?: undefined; inspect?: false }
  /** screens の mount で、画面を描く */
  | { api: ScreenApi; link?: false; screen: string; code?: undefined; cover?: undefined; inspect?: false }
  /** code の render で、ノートのコードブロックを描く。api.source が変わると update を呼ぶ */
  | { api: CodeApi; link?: false; screen?: undefined; code: string; cover?: undefined; inspect?: false }
  /** covers の mount で、概要のカードを描く */
  | { api: CoverApi; link?: false; screen?: undefined; code?: undefined; cover: string; inspect?: false }
  /** inspect の mount で、詳細欄の節を描く */
  | { api: InspectApi; link?: false; screen?: undefined; code?: undefined; cover?: undefined; inspect: true }
)

/** 素の select が一覧を開くキー。 */
const OPEN_KEYS = new Set([' ', 'Enter', 'F4'])

const optionsOf = (s: HTMLSelectElement) =>
  [...s.options].filter((o) => !o.disabled && !o.hidden).map((o) => ({ value: o.value, label: o.label }))

export function PluginView(props: PluginViewProps) {
  let root!: HTMLDivElement
  let el!: HTMLDivElement
  // プラグインの描く根は本体と別の render なので、部品を出す窓は描く関数に渡す
  const host = useHost()
  const [error, setError] = createSignal<string>()
  // プラグインが描いた素の select は、OS の一覧の代わりに本体の一覧で開く。値と input・change は素の select と同じに扱う
  const [picking, setPicking] = createSignal<HTMLSelectElement>()
  const selectOf = (t: EventTarget | null) => {
    const s = t instanceof Element ? t.closest('select') : null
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
  let unmount: (() => void) | undefined
  let release: (() => void) | undefined
  let closed = false
  const close = () => {
    try {
      unmount?.()
    } catch (e) {
      console.warn('プラグインの表示を閉じられない', e)
    }
    unmount = undefined
  }
  const [code, setCode] = createSignal<CodeModule>()
  onSettled(() =>
    onFailureIn(el, (e) => {
      if (closed) return
      scriptFailed(props.url, e)
      setCode(undefined)
      close()
      el.replaceChildren()
      setError(`プラグインの表示に失敗しました：${message(e)}`)
    }),
  )
  const codeApi = () => (props.code !== undefined ? props.api : undefined)
  createEffect(
    () => codeApi()?.source,
    () => {
      const c = code()
      const api = codeApi()
      if (!c || !api) return
      try {
        if (c.update) c.update(el, api)
        else {
          unmount?.()
          el.replaceChildren()
          unmount = c.render(el, api, host) ?? undefined
        }
      } catch (e) {
        scriptFailed(props.url, e)
        setError(`プラグインの表示に失敗しました：${message(e)}`)
      }
    },
    { defer: true },
  )
  /** mount の戻り値を待ち、閉じる関数を持つか、false なら onDecline を呼ぶ。 */
  const settle = async (r: Mounted | Promise<Mounted>) => {
    const done = await r
    if (done === false) {
      if (!closed) {
        el.replaceChildren()
        props.onDecline?.()
      }
      return
    }
    if (closed) done?.()
    else unmount = done ?? undefined
  }
  onSettled(() => {
    const draw = props.draw ?? 'mount'
    const what = draw === 'mount' ? '詳細表示' : '埋め込み表示'
    let loaded = false
    loadUi(props.url)
      .then(async (mod) => {
        loaded = true
        if (closed) return
        release = holdStyle(props.url)
        if (props.code !== undefined) {
          const c = mod.code?.[props.code]
          if (!c) throw new Error(`コードブロックの関数（code.${props.code}.render）が見つかりません`)
          unmount = c.render(el, props.api, host) ?? undefined
          setCode(() => c)
          return
        }
        if (props.screen !== undefined) {
          const screen = mod.screens?.[props.screen]
          if (!screen) throw new Error(`画面の関数（screens.${props.screen}.mount）が見つかりません`)
          unmount = screen.mount(el, props.api, host) ?? undefined
          return
        }
        if (props.cover !== undefined) {
          const cover = mod.covers?.[props.cover]
          if (!cover) throw new Error(`カードの関数（covers.${props.cover}.mount）が見つかりません`)
          unmount = cover.mount(el, props.api, host) ?? undefined
          return
        }
        if (props.inspect) {
          if (!mod.inspect) throw new Error('詳細欄の関数（inspect.mount）が見つかりません')
          unmount = mod.inspect.mount(el, props.api, host) ?? undefined
          return
        }
        if (props.link) {
          const fn = mod.links?.[draw]
          if (!fn) throw new Error(`URL の${what}の関数（links.${draw}）が見つかりません`)
          unmount = fn(el, props.api, host) ?? undefined
          return
        }
        const fn = mod[draw]
        if (!fn) throw new Error(`${what}の関数（${draw}）が見つかりません`)
        await settle(fn(el, props.api, host))
      })
      .catch((e: unknown) => {
        // 読み込みの失敗は loadUi が知らせる
        if (loaded) scriptFailed(props.url, e)
        setError(`プラグインの表示に失敗しました：${message(e)}`)
      })
      .finally(() => closed || props.onReady?.())
  })
  onCleanup(() => {
    closed = true
    close()
    release?.()
  })
  return (
    <div ref={root} class={`${styles.root} ${props.class ?? ''}`}>
      {/* 埋め込みは中身の高さで並べるので、本文のスクロールを止めないよう送る枠にしない */}
      <Show
        when={props.draw === 'embed' || props.code !== undefined || props.cover !== undefined || props.inspect}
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
