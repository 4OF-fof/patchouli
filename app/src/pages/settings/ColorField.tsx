import { For, Show, createSignal } from 'solid-js'
import { type Oklch, formatOklch, inSrgb, parseColor, toHex } from '../../model/color'
import { Popover } from '@patchouli/ui'
import styles from './ColorField.module.css'

export interface ColorFieldProps {
  label: string
  value: Oklch
  /** `oklch(...)` か、手で入れた `#rrggbb` を渡す。 */
  onChange: (value: string) => void
  disabled?: boolean
}

/** 色見本のボタン。押すと、明るさ・鮮やかさ・色相を動かす層を出す。 */
export function ColorField(props: ColorFieldProps) {
  let button!: HTMLButtonElement
  const [open, setOpen] = createSignal(false)
  return (
    <>
      <button
        ref={button}
        type="button"
        class={styles.swatch}
        style={{ background: formatOklch(props.value) }}
        aria-label={`${props.label}の色を選択`}
        aria-expanded={open() ? 'true' : 'false'}
        disabled={props.disabled}
        onClick={() => setOpen(!open())}
      />
      <Popover
        open={open()}
        onClose={() => setOpen(false)}
        anchor={button}
        side="bottom"
        align="start"
        role="dialog"
        aria-label={`${props.label}の色`}
        class={styles.pop}
        onOpen={(el) => el.querySelector('input')?.focus()}
      >
        <Show when={open()}>
          <ColorPanel {...props} />
        </Show>
      </Popover>
    </>
  )
}

const SLIDERS = [
  { key: 'l', label: '明るさ', max: 1, step: 0.005, digits: 2 },
  { key: 'c', label: '鮮やかさ', max: 0.3, step: 0.001, digits: 3 },
  { key: 'h', label: '色相', max: 360, step: 1, digits: 0 },
] as const

const track = (o: Oklch, key: 'l' | 'c' | 'h') => {
  // 暗い色や明るい色でも、鮮やかさと色相の帯が見分けられるようにする
  const base = key === 'l' ? o : { ...o, l: Math.min(0.8, Math.max(0.55, o.l)) }
  const at = (v: number) => formatOklch({ ...base, [key]: v })
  const stops = key === 'h' ? [0, 60, 120, 180, 240, 300, 360] : key === 'l' ? [0, 0.5, 1] : [0, 0.15, 0.3]
  return `linear-gradient(to right, ${stops.map(at).join(', ')})`
}

function ColorPanel(props: ColorFieldProps) {
  const [hex, setHex] = createSignal(toHex(props.value))
  const [bad, setBad] = createSignal(false)
  const [want, setWant] = createSignal(props.value.c)

  const setPart = (key: 'l' | 'c' | 'h', v: number) => {
    if (key === 'c') setWant(v)
    // 色相や明るさを動かして sRGB の外に出ても、入るところへ戻れば元の鮮やかさに戻す
    const next = inSrgb({ ...props.value, c: want(), [key]: v })
    setHex(toHex(next))
    setBad(false)
    props.onChange(formatOklch(next))
  }
  const commitHex = () => {
    const t = hex().trim().toLowerCase()
    const v = parseColor(t.startsWith('#') ? t : `#${t}`)
    setBad(!v)
    if (!v) return
    setWant(v.c)
    const h = t.startsWith('#') ? t : `#${t}`
    setHex(h)
    if (h !== toHex(props.value)) props.onChange(h)
  }

  return (
    <>
      <div class={styles.head}>
        <span class={styles.big} style={{ background: formatOklch(props.value) }} />
        <div class={styles.what}>
          <span class={styles.name}>{props.label}</span>
          <input
            class={styles.hex}
            autocomplete="off"
            value={hex()}
            aria-label="カラーコード"
            aria-invalid={bad() ? 'true' : 'false'}
            spellcheck="false"
            onInput={(e) => setHex(e.currentTarget.value)}
            onChange={commitHex}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitHex()
            }}
          />
        </div>
      </div>
      <div class={styles.sliders}>
        <For each={SLIDERS}>
          {(s) => (
            <label class={styles.slider}>
              <span>{s.label}</span>
              <input
                type="range"
                class={styles.range}
                min={0}
                max={s.max}
                step={s.step}
                value={props.value[s.key]}
                style={{ '--track': track(props.value, s.key) }}
                onInput={(e) => setPart(s.key, Number(e.currentTarget.value))}
              />
              <span class={styles.num}>{props.value[s.key].toFixed(s.digits)}</span>
            </label>
          )}
        </For>
      </div>
    </>
  )
}
