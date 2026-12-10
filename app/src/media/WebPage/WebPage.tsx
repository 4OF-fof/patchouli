import { Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js'
import { type JSX, Portal } from '@solidjs/web'
import type { BrowserActions } from '../../backend/types'
import { Button, IconButton, useHost, useShown } from '@patchouli/ui'
import { useTabDim, useTabFocus } from '@patchouli/frame'
import { token } from '@patchouli/motion'
import { appearance } from '../../model/prefs'
import { useSound } from '../../shell/sound'
import { onLayout, pagePointer, setHole } from './layer'
import styles from './WebPage.module.css'

export interface WebPageProps {
  url: string
  /** ないときは iframe で出す（読み込みを断るサイトは出せない）。 */
  browser?: BrowserActions
  onOpenDefault?: (url: string) => void
  /** アドレスバーの行の右端に置くもの。 */
  trail?: JSX.Element
  /** あれば、アドレスバーの行をページの上に置かず、ここに出す。 */
  barAt?: HTMLElement
  class?: string
}

/** 外のページ。別のウィンドウに出しているあいだは、WebView を重ねられないので iframe で出す。 */
export function WebPage(props: WebPageProps) {
  const host = useHost()
  return (
    <Show when={host().main} fallback={<Page {...props} browser={undefined} />}>
      <Page {...props} />
    </Show>
  )
}

/**
 * browser があれば、本体とは別の WebView を枠の位置に重ねる。
 * 別の WebView は本体の画面とは別に描かれるので、枠が隠れたり動いたりしたら合わせて隠し、動かす。
 */
function Page(props: WebPageProps) {
  // 画面を読み直しても前の WebView と名前が重ならないようにする
  const key = `page-${crypto.randomUUID()}`
  const active = useShown()
  const dim = useTabDim()
  const focusTab = useTabFocus()
  const sound = useSound()
  let frame!: HTMLDivElement
  let iframe: HTMLIFrameElement | undefined
  let last = ''
  const [at, setAt] = createSignal(() => props.url)
  const [can, setCan] = createSignal({ back: false, forward: false })
  const [popup, setPopup] = createSignal<string>()
  // 本体の画面の暗くする面は外のページの上に見えないので、ページの中に同じ色の面を重ねる
  let shaded = false
  const shade = () => {
    const b = props.browser
    const on = dim()
    if (!b || (!on && !shaded)) return
    shaded = on
    const color = on ? token(frame, '--shade') : null
    b.shade(key, color).catch((e: unknown) => console.warn('外のページを暗くできない', e))
  }
  const sync = () => {
    const b = props.browser
    if (!b) return
    const r = frame.getBoundingClientRect()
    const shown =
      active() &&
      frame.isConnected &&
      r.width > 0 &&
      r.height > 0 &&
      frame.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    const now = shown ? `${props.url} ${r.left} ${r.top} ${r.width} ${r.height}` : ''
    if (now === last) return
    last = now
    setHole(key, shown ? frame : undefined, b)
    const done = shown
      ? b.show(key, props.url, { x: r.left, y: r.top, width: r.width, height: r.height }).then(() => {
          if (dim()) shade()
        })
      : b.hide(key)
    done.catch((e: unknown) => console.warn('外のページを出せない', e))
  }
  onSettled(() => {
    if (!props.browser) return undefined
    const off = props.browser.onMoved((k, p) => {
      if (k !== key) return
      setAt(p.url)
      setCan({ back: p.back, forward: p.forward })
    })
    const offPopup = props.browser.onPopup((k, url) => k === key && props.onOpenDefault && setPopup(url))
    const offAudio = props.browser.onAudio((k, on) => k === key && sound(on))
    // 作ったときにもフォーカスが移るので、カーソルがページの上にあるときだけ、押されたとみなす
    const offFocus = props.browser.onFocus((k) => {
      const p = pagePointer()
      const r = frame.getBoundingClientRect()
      if (k === key && p && p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom) focusTab()
    })
    sync()
    return () => {
      off()
      offPopup()
      offAudio()
      offFocus()
      setHole(key, undefined)
      props.browser?.close(key).catch((e: unknown) => console.warn('外のページを閉じられない', e))
    }
  })
  createEffect(
    () => Boolean(active() && props.browser),
    (on) => (on ? onLayout(sync) : undefined),
  )
  createEffect(
    () => [props.url, props.browser, active()] as const,
    ([url]) => {
      if (url) sync()
    },
  )
  // ページを開き直すと重ねた面が消えるので、開いたページが変わるたびに重ね直す。テーマを変えたら色を読み直す
  createEffect(
    () => [dim(), at(), appearance()] as const,
    () => shade(),
  )
  const parts = () => {
    try {
      const u = new URL(at())
      return { head: `${u.protocol}//`, host: u.host, rest: at().slice(u.protocol.length + 2 + u.host.length) }
    } catch {
      return { head: '', host: at(), rest: '' }
    }
  }
  const [copied, setCopied] = createSignal(false)
  let copiedTimer = 0
  onCleanup(() => clearTimeout(copiedTimer))
  const copy = () =>
    navigator.clipboard.writeText(at()).then(
      () => {
        setCopied(true)
        clearTimeout(copiedTimer)
        copiedTimer = window.setTimeout(() => setCopied(false), 1500)
      },
      (e: unknown) => console.warn('URL をコピーできない', e),
    )
  const go = (to: 'back' | 'forward' | 'reload') => {
    if (props.browser) {
      props.browser.go(key, to).catch((e: unknown) => console.warn('外のページを動かせない', e))
    } else if (to === 'reload' && iframe) {
      iframe.src = props.url
    }
  }
  const bar = () => (
    <div class={styles.bar} data-inline={!!props.barAt || undefined}>
      <span class={styles.side}>
        <IconButton size="sm" icon="goBack" label="戻る" disabled={!can().back} onClick={() => go('back')} />
        <IconButton size="sm" icon="goForward" label="進む" disabled={!can().forward} onClick={() => go('forward')} />
        <IconButton size="sm" icon="reload" label="再読み込み" onClick={() => go('reload')} />
      </span>
      <span class={styles.address}>
        <IconButton
          size="sm"
          icon={copied() ? 'check' : 'link'}
          label={copied() ? 'コピーしました' : 'URL をコピー'}
          onClick={copy}
        />
        <span class={styles.url} title={at()}>
          {parts().head}
          <b>{parts().host}</b>
          {parts().rest}
        </span>
        <Show when={props.onOpenDefault}>
          {(open) => <IconButton size="sm" icon="external" label="既定のブラウザで開く" onClick={() => open()(at())} />}
        </Show>
      </span>
      <span class={styles.trail}>{props.trail}</span>
    </div>
  )
  return (
    <div class={`${styles.root} ${props.class ?? ''}`}>
      <Show when={props.barAt} keyed fallback={bar()}>
        {(el) => (
          <Portal mount={el}>
            <div data-fill="">{bar()}</div>
          </Portal>
        )}
      </Show>
      <Show
        when={props.browser}
        fallback={
          <iframe
            ref={iframe}
            class={styles.frame}
            src={props.url}
            title={parts().host}
            sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
          />
        }
      >
        <div ref={frame} class={styles.frame} />
      </Show>
      <Show when={popup()}>
        {(url) => (
          <div data-cover class={styles.popup} role="alertdialog" aria-label="新しいウィンドウ">
            <p>ページが新しいウィンドウを開こうとしています</p>
            <span class={styles.popupUrl} title={url()}>
              {url()}
            </span>
            <span class={styles.popupActions}>
              <Button onClick={() => setPopup(undefined)}>キャンセル</Button>
              <Button
                variant="primary"
                onClick={() => {
                  props.onOpenDefault?.(url())
                  setPopup(undefined)
                }}
              >
                既定のブラウザで開く
              </Button>
            </span>
          </div>
        )}
      </Show>
    </div>
  )
}
