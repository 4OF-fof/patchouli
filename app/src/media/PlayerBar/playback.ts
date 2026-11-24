import { createSignal } from 'solid-js'

/** 動画と音声で共通の音量・消音・再生速度。次に起動したときも引き継ぐ */
export interface Playback {
  volume: number
  muted: boolean
  rate: number
}

const RATES = [1, 1.5, 2, 0.5]

const DEFAULT: Playback = { volume: 1, muted: false, rate: 1 }

const KEY = 'patchouli.playback'

const read = (): Playback => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    const saved: Record<string, unknown> = typeof raw === 'object' && raw ? { ...raw } : {}
    const { volume, muted, rate } = saved
    return {
      volume: typeof volume === 'number' && volume >= 0 && volume <= 1 ? volume : DEFAULT.volume,
      muted: typeof muted === 'boolean' ? muted : DEFAULT.muted,
      rate: RATES.find((r) => r === rate) ?? DEFAULT.rate,
    }
  } catch {
    return DEFAULT
  }
}

// signal に書いた値は反映されるまで読めないので、続けて変えても前の変更を消さないよう、最新の値をここで持つ
let current = read()

const [playback, setAll] = createSignal<Playback>(current)

export { playback }

export const setPlayback = (patch: Partial<Playback>) => {
  const p = current
  const next = { ...p, ...patch }
  if (next.volume === p.volume && next.muted === p.muted && next.rate === p.rate) return
  current = next
  setAll(next)
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {}
}

export const toggleMuted = () => setPlayback({ muted: !current.muted })

export const nextRate = () => setPlayback({ rate: RATES[(RATES.indexOf(current.rate) + 1) % RATES.length] ?? 1 })
