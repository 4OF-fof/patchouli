import { For, Show, createMemo, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
  type Condition,
  type Entry,
  type Field,
  type Match,
  type FolderName,
  NO_CONDITION,
  type Rule,
  fieldLabel,
  isGroup,
  opLabel,
  opsOf,
  pruned,
  simpleOf,
  valueLabel,
} from '../../model/condition'
import { fold } from '../../model/search'
import { Button, Chip, Icon, IconButton, Input, Menu, Popover } from '@patchouli/ui'
import { type Facet, type FacetOption, chipKindOf, toggled } from './filter'
import styles from './FilterColumn.module.css'

export interface FilterColumnProps {
  filter: Condition
  onFilter: (c: Condition) => void
  facets: Facet[]
  /** 詳細な絞り込みで選べる段 */
  fields: Field[]
  /** 詳細な絞り込みで値を選ぶ候補 */
  choices: (f: Field) => FacetOption[]
  folderName: FolderName
  /** 詳細な絞り込みで表示するか */
  detailed: boolean
  onDetailed: (on: boolean) => void
  /** 見出しの右に置くボタン */
  tools?: JSX.Element
  /** 下端に置くもの */
  foot?: JSX.Element
}

/** 一覧の右に開く絞り込みの列。普段は段ごとの候補を、詳細な絞り込みでは条件の行を並べる。 */
export function FilterColumn(props: FilterColumnProps) {
  const toggleDetailed = () => {
    if (props.detailed) props.onFilter(pruned(props.filter))
    props.onDetailed(!props.detailed)
  }
  return (
    <aside class={styles.root} aria-label="絞り込み">
      <div class={styles.body}>
        <div class={styles.head}>
          <h2 class={styles.title}>{props.detailed ? '詳細な絞り込み' : '絞り込み'}</h2>
          <IconButton
            size="sm"
            icon="sliders"
            label="詳細な絞り込み"
            pressed={props.detailed}
            onClick={toggleDetailed}
          />
          {props.tools}
        </div>
        <Input
          icon="search"
          aria-label="名前で絞り込み"
          placeholder="名前で絞り込み"
          value={props.filter.name}
          onInput={(name) => props.onFilter({ ...props.filter, name })}
        />
        <Show
          when={props.detailed}
          fallback={
            <Facets filter={props.filter} onFilter={props.onFilter} facets={props.facets} onDetail={toggleDetailed} />
          }
        >
          <Rules
            filter={props.filter}
            onFilter={props.onFilter}
            fields={props.fields}
            choices={props.choices}
            folderName={props.folderName}
          />
        </Show>
      </div>
      <Show when={props.foot}>
        <div class={styles.foot}>{props.foot}</div>
      </Show>
    </aside>
  )
}

/** 段ごとに最初に出す候補の数 */
const LIMIT = 6

interface FacetsProps {
  filter: Condition
  onFilter: (c: Condition) => void
  facets: Facet[]
  onDetail: () => void
}

/** 普段の表示。段の中はいずれか、段どうしはすべてに一致する */
function Facets(props: FacetsProps) {
  const [expanded, setExpanded] = createSignal<ReadonlySet<Field>>(new Set())
  const simple = createMemo(() => simpleOf(props.filter))
  const expand = (key: Field) => setExpanded((s) => new Set([...s, key]))
  return (
    <>
      <Show when={!simple()}>
        <div class={styles.notice}>
          <p class={styles.noticeTitle}>
            <Icon name="sliders" size={14} />
            詳細な条件で絞り込んでいます
          </p>
          <div class={styles.actions}>
            <Button size="sm" variant="primary" onClick={props.onDetail}>
              詳細な絞り込みで編集
            </Button>
            <Button size="sm" variant="quiet" onClick={() => props.onFilter(NO_CONDITION)}>
              絞り込みを解除
            </Button>
          </div>
        </div>
      </Show>
      <div class={styles.facets} inert={!simple() || undefined} data-off={!simple() || undefined}>
        <For each={props.facets.filter((f) => f.options.length > 0)} keyed={(f) => f.key}>
          {(f) => {
            const shown = () => (expanded().has(f().key) ? f().options : f().options.slice(0, LIMIT))
            return (
              <section class={styles.facet}>
                <h3 class={styles.heading}>{f().label}</h3>
                <For each={shown()} keyed={(o) => o.value}>
                  {(o) => {
                    const on = () => !!simple()?.[f().key]?.includes(o().value)
                    return (
                      <label
                        class={styles.option}
                        data-state={on() ? 'in' : undefined}
                        data-none={o().count === 0 || undefined}
                      >
                        <input
                          type="checkbox"
                          class={styles.input}
                          checked={on()}
                          onChange={() => props.onFilter(toggled(props.filter, f().key, o().value))}
                        />
                        <span class={styles.box} aria-hidden="true">
                          <Icon name="check" size={10} />
                        </span>
                        <span class={styles.name}>{o().label}</span>
                        <span class={styles.count}>{o().count}</span>
                      </label>
                    )
                  }}
                </For>
                <Show when={!expanded().has(f().key) && f().options.length > LIMIT}>
                  <button type="button" class={styles.more} onClick={() => expand(f().key)}>
                    すべて表示（{f().options.length}）
                  </button>
                </Show>
              </section>
            )
          }}
        </For>
      </div>
    </>
  )
}

interface PickProps<T extends string> {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
  danger?: boolean
}

/** 行の中の小さな選択。押すとメニューを開く */
function Pick<T extends string>(props: PickProps<T>) {
  let button!: HTMLButtonElement
  const [open, setOpen] = createSignal(false)
  return (
    <>
      <button
        ref={button}
        type="button"
        class={styles.pick}
        data-danger={props.danger || undefined}
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={open() ? 'true' : 'false'}
        onClick={() => setOpen(!open())}
      >
        {props.options.find((o) => o.value === props.value)?.label}
        <Icon name="chevronDown" size={12} />
      </button>
      <Menu
        open={open()}
        onClose={() => setOpen(false)}
        label={props.label}
        anchor={button}
        items={props.options.map((o) => ({
          label: o.label,
          checked: o.value === props.value,
          onSelect: () => props.onChange(o.value),
        }))}
      />
    </>
  )
}

const MATCHES: { value: Match; label: string }[] = [
  { value: 'all', label: 'すべて' },
  { value: 'any', label: 'いずれか' },
]

function MatchLine(props: { match: Match; onMatch: (m: Match) => void; onRemove?: () => void }) {
  return (
    <div class={styles.match}>
      次の
      <Pick label="一致条件" value={props.match} options={MATCHES} onChange={props.onMatch} />
      に一致
      <Show when={props.onRemove}>
        {(remove) => (
          <IconButton size="sm" icon="close" label="条件グループを削除" class={styles.end} onClick={() => remove()()} />
        )}
      </Show>
    </div>
  )
}

interface RulesProps {
  filter: Condition
  onFilter: (c: Condition) => void
  fields: Field[]
  choices: (f: Field) => FacetOption[]
  folderName: FolderName
}

const groupOf = (e: Entry) => (isGroup(e) ? e : undefined)
const ruleOf = (e: Entry) => (isGroup(e) ? undefined : e)

/** 詳細な絞り込み。行とまとまりを組み立てる */
function Rules(props: RulesProps) {
  const c = () => props.filter
  const set = (rules: Condition['rules']) => props.onFilter({ ...c(), rules })
  const fresh = (): Rule => ({ field: props.fields[0] ?? 'kind', op: 'any', values: [] })
  return (
    <>
      <MatchLine match={c().match} onMatch={(match) => props.onFilter({ ...c(), match })} />
      <For each={c().rules} keyed={false}>
        {(e, i) => (
          <Show
            when={groupOf(e())}
            fallback={
              <Show when={ruleOf(e())}>
                {(r) => (
                  <RuleBox
                    rule={r()}
                    fields={props.fields}
                    choices={props.choices}
                    folderName={props.folderName}
                    onChange={(x) => set(c().rules.with(i, x))}
                    onRemove={() => set(c().rules.toSpliced(i, 1))}
                  />
                )}
              </Show>
            }
          >
            {(g) => (
              <div class={styles.group}>
                <MatchLine
                  match={g().match}
                  onMatch={(match) => set(c().rules.with(i, { ...g(), match }))}
                  onRemove={() => set(c().rules.toSpliced(i, 1))}
                />
                <For each={g().rules} keyed={false}>
                  {(r, j) => (
                    <RuleBox
                      rule={r()}
                      fields={props.fields}
                      choices={props.choices}
                      folderName={props.folderName}
                      onChange={(x) => set(c().rules.with(i, { ...g(), rules: g().rules.with(j, x) }))}
                      onRemove={() => {
                        const rules = g().rules.toSpliced(j, 1)
                        set(rules.length ? c().rules.with(i, { ...g(), rules }) : c().rules.toSpliced(i, 1))
                      }}
                    />
                  )}
                </For>
                <Button
                  size="sm"
                  variant="quiet"
                  icon="plus"
                  class={styles.start}
                  onClick={() => set(c().rules.with(i, { ...g(), rules: [...g().rules, fresh()] }))}
                >
                  条件を追加
                </Button>
              </div>
            )}
          </Show>
        )}
      </For>
      <div class={styles.adds}>
        <Button size="sm" variant="quiet" icon="plus" onClick={() => set([...c().rules, fresh()])}>
          条件を追加
        </Button>
        <Button
          size="sm"
          variant="quiet"
          icon="plus"
          onClick={() => set([...c().rules, { match: 'any', rules: [fresh()] }])}
        >
          条件グループを追加
        </Button>
      </div>
    </>
  )
}

interface RuleBoxProps {
  rule: Rule
  fields: Field[]
  choices: (f: Field) => FacetOption[]
  folderName: FolderName
  onChange: (r: Rule) => void
  onRemove: () => void
}

/** 詳細な絞り込みの行。対象・一致の方法・値を選ぶ */
function RuleBox(props: RuleBoxProps) {
  const r = () => props.rule
  const setField = (field: Field) =>
    props.onChange({ field, op: opsOf(field).includes(r().op) ? r().op : 'any', values: [] })
  return (
    <div class={styles.rule}>
      <div class={styles.ruleHead}>
        <Pick
          label="対象"
          value={r().field}
          options={props.fields.map((f) => ({ value: f, label: fieldLabel(f) }))}
          onChange={setField}
        />
        <Pick
          label="一致条件"
          value={r().op}
          options={opsOf(r().field).map((op) => ({ value: op, label: opLabel(r().field, op) }))}
          onChange={(op) => props.onChange({ ...r(), op })}
          danger={r().op === 'none'}
        />
        <IconButton size="sm" icon="close" label="条件を削除" class={styles.end} onClick={props.onRemove} />
      </div>
      <div class={styles.values}>
        <For each={r().values}>
          {(v) => (
            <Chip
              kind={chipKindOf(r().field)}
              onRemove={() => props.onChange({ ...r(), values: r().values.filter((x) => x !== v) })}
              removeLabel={`「${valueLabel(r().field, v, props.folderName)}」を削除`}
            >
              {valueLabel(r().field, v, props.folderName)}
            </Chip>
          )}
        </For>
        <ValuePicker
          field={r().field}
          values={r().values}
          choices={props.choices}
          onChange={(values) => props.onChange({ ...r(), values })}
        />
      </div>
    </div>
  )
}

interface ValuePickerProps {
  field: Field
  values: string[]
  choices: (f: Field) => FacetOption[]
  onChange: (values: string[]) => void
}

/** 行に値を追加するポップオーバー。検索して、選択と解除を続けて行える */
function ValuePicker(props: ValuePickerProps) {
  let button!: HTMLButtonElement
  const [open, setOpen] = createSignal(false)
  const [q, setQ] = createSignal('')
  const shown = createMemo(() => {
    if (!open()) return []
    const k = fold(q().trim())
    return props.choices(props.field).filter((o) => !k || fold(o.label).includes(k))
  })
  const toggle = (v: string) =>
    props.onChange(props.values.includes(v) ? props.values.filter((x) => x !== v) : [...props.values, v])
  return (
    <>
      <button
        ref={button}
        type="button"
        class={styles.add}
        aria-haspopup="dialog"
        aria-expanded={open() ? 'true' : 'false'}
        onClick={() => setOpen(!open())}
      >
        <Icon name="plus" size={12} />
        追加
      </button>
      <Popover
        open={open()}
        onClose={() => {
          setOpen(false)
          setQ('')
        }}
        anchor={button}
        role="dialog"
        aria-label={`${fieldLabel(props.field)}を選択`}
        class={styles.picker}
        onOpen={(el) => el.querySelector('input')?.focus()}
      >
        <Input icon="search" aria-label="検索" placeholder="検索" value={q()} onInput={setQ} />
        <div class={styles.pickerList}>
          <For each={shown()} keyed={(o) => o.value} fallback={<p class={styles.meta}>一致する候補がありません</p>}>
            {(o) => (
              <label class={styles.option} data-state={props.values.includes(o().value) ? 'in' : undefined}>
                <input
                  type="checkbox"
                  class={styles.input}
                  checked={props.values.includes(o().value)}
                  onChange={() => toggle(o().value)}
                />
                <span class={styles.box} aria-hidden="true">
                  <Icon name="check" size={10} />
                </span>
                <span class={styles.name}>{o().label}</span>
                <span class={styles.count}>{o().count}</span>
              </label>
            )}
          </For>
        </div>
      </Popover>
    </>
  )
}
