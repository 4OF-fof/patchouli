import { createEffect, createMemo, createSignal } from 'solid-js'

export type WaveformOf = (id: string) => Promise<Uint8Array | null>

/**
 * 素材の波形を読み、届いたら返す。波形は作るのに時間がかかり、Loading で待つとプレーヤーが作り直されて再生が止まるので、待たずに届いたら差し替える。
 * 波形はサムネイルと一緒にできるので、素材かサムネイルが変わったら読み直す。読み直しのあいだは、同じ素材なら前の波形を返す。
 */
export function useWaveform(item: () => { id: string; thumb?: string } | undefined, of: WaveformOf | undefined) {
  // 項目は同じオブジェクトのまま中身が変わるので、比べる値は写してから返す
  const target = createMemo(
    () => {
      const it = of ? item() : undefined
      return it && { id: it.id, thumb: it.thumb }
    },
    { equals: (x, y) => x?.id === y?.id && x?.thumb === y?.thumb },
  )
  const [shown, setShown] = createSignal<{ id: string; wave: Uint8Array | null }>()
  createEffect(target, (t) => {
    if (!t || !of) return undefined
    let live = true
    setShown((prev) => (prev?.id === t.id ? prev : { id: t.id, wave: null }))
    void of(t.id)
      .then(
        (x) => x ?? null,
        () => null,
      )
      .then((wave) => {
        if (live) setShown({ id: t.id, wave })
      })
    return () => {
      live = false
    }
  })
  return shown
}
