import { useContext } from 'solid-js'
import { useBackend, useNotify } from '../../app/services'
import { WebPage as Browser } from '../../media/WebPage/WebPage'
import { BandSlotsProvider } from '../../shell/band/PageBar'
import type { WebView } from '.'
import styles from './WebPage.module.css'

/** 内蔵ブラウザで開いた URL。移動と URL の欄は帯に置き、帯のない所では上に並べる。 */
export function WebPage(props: { view: WebView }) {
  const backend = useBackend()
  const { failOpen } = useNotify()
  const slots = useContext(BandSlotsProvider)
  return (
    <section class={styles.root} aria-label="ウェブページ">
      <Browser
        url={props.view.url}
        browser={backend.browser}
        onOpenDefault={backend.openUrl && ((u) => void backend.openUrl?.(u).catch(failOpen))}
        barAt={slots?.tools()}
        class={styles.root}
      />
    </section>
  )
}
