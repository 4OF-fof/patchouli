/* @refresh reload */
import { isTauri } from '@tauri-apps/api/core'
import { type JSX, render } from '@solidjs/web'
import { App } from './App'
import { DesktopFrame } from './DesktopFrame'
import { ScrollbarHost, TooltipHost } from '@patchouli/ui'
import { connect } from '@patchouli/frame'
import { type Opened, pickBackend } from './backend'
import { coverPage, pagePointer } from './media/WebPage/layer'
import { applyPrefs, prefs } from './model/prefs'
import { LibraryError } from './shell/frame/LibraryError'
import { LibraryLoading } from './shell/frame/LibraryLoading'
import './index.css'

const root = document.getElementById('root')!
connect({ cover: coverPage, pointer: pagePointer })

let shown: (() => void) | undefined

void openMain()

function show(main: () => JSX.Element) {
  shown?.()
  shown = render(
    () => (
      <>
        {isTauri() ? <DesktopFrame>{main()}</DesktopFrame> : main()}
        <TooltipHost />
        <ScrollbarHost />
      </>
    ),
    root,
  )
}

async function openMain() {
  // CSS の既定はダークなので、最初の描画より前にテーマを当てる
  applyPrefs(prefs())
  show(() => <LibraryLoading />)
  const backend = await pickBackend()
  void backend.open().then(
    (o: Opened) => {
      if (o.problems.length) console.warn('読めなかったもの', o.problems)
      const notice = o.problems.length ? `${o.problems.length} 件を読み込めませんでした` : undefined
      show(() => <App {...o} notice={notice} backend={backend} />)
    },
    // 開けていないライブラリに書き込もうとしないよう、アプリは出さない
    (e: unknown) => {
      show(() => (
        <LibraryError
          reason={e instanceof Error ? e.message : String(e)}
          libraries={backend.libraries}
          onChoose={backend.chooseLibrary && (() => backend.chooseLibrary!())}
          onReopen={() => window.location.reload()}
        />
      ))
    },
  )
}
