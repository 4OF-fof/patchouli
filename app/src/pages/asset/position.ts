import { type Signal, createSignal } from 'solid-js'
import type { EntryView } from '../entry'
import type { AssetView } from '.'

// 素材の画面で動いた位置。並びの View に書くと画面が作り直されるので、別に持つ
const positions = new WeakMap<AssetView | EntryView, Signal<number>>()

export const assetIndexOf = (v: AssetView | EntryView) => {
  const s = positions.get(v) ?? createSignal(v.index)
  positions.set(v, s)
  return s
}

export const assetIndex = (v: AssetView | EntryView) => assetIndexOf(v)[0]()
