import {
  AppWindow,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpDown,
  AudioWaveform,
  Bold,
  BookMarked,
  Briefcase,
  Calendar,
  Check,
  CircleAlert,
  CircleCheck,
  CircleStop,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsDownUp,
  Code,
  Columns2,
  Copy,
  CopyPlus,
  Download,
  Ellipsis,
  ExternalLink,
  File,
  FileArchive,
  FilePlus,
  FileQuestionMark,
  FileText,
  Film,
  Folder,
  FolderInput,
  FolderSearch,
  Folders,
  FolderSync,
  Funnel,
  Globe,
  GripHorizontal,
  GripVertical,
  Hash,
  Heading1,
  Heading2,
  Heading3,
  House,
  Image,
  ImageOff,
  Import,
  Info,
  Italic,
  Keyboard,
  LayoutDashboard,
  LayoutGrid,
  Library,
  Link,
  Lock,
  List,
  ListOrdered,
  ListTodo,
  ListTree,
  Maximize,
  Maximize2,
  Merge,
  Minus,
  Minimize,
  Package,
  PanelLeft,
  Pause,
  Pencil,
  PictureInPicture2,
  Pin,
  Play,
  Plus,
  Puzzle,
  Quote,
  Repeat,
  RotateCcw,
  RotateCw,
  Rows2,
  Save,
  Search,
  Layers,
  SeparatorHorizontal,
  Settings,
  Sigma,
  SlidersHorizontal,
  Sparkles,
  SquareCode,
  Strikethrough,
  SunMoon,
  Table,
  Tag,
  Trash2,
  TriangleAlert,
  Volume2,
  VolumeX,
  Workflow,
  X,
} from '@lucide/solid'
import { type Component, Show } from 'solid-js'
import { Dynamic } from '@solidjs/web'
import styles from './Icon.module.css'

type Glyph = Component<{ size: number; strokeWidth: number; class?: string; 'aria-hidden': 'true' }>

// プラグインに渡す型の宣言に @lucide/solid の型を出さないよう、値の型を Glyph にそろえる
const glyphs = <K extends string>(icons: Record<K, Glyph>) => icons

const ICONS = glyphs({
  box: Package,
  chevron: ChevronRight,
  chevronDown: ChevronDown,
  chevronUp: ChevronUp,
  back: ChevronLeft,
  forward: ChevronRight,
  sidebar: PanelLeft,
  pin: Pin,
  peek: PictureInPicture2,
  play: Play,
  pause: Pause,
  repeat: Repeat,
  skipBack: RotateCcw,
  skipForward: RotateCw,
  volume: Volume2,
  muted: VolumeX,
  fullscreen: Maximize,
  unfullscreen: Minimize,
  search: Search,
  home: House,
  folder: Folder,
  group: Folder,
  project: Briefcase,
  collection: Folders,
  smartFolder: FolderSearch,
  hash: Hash,
  settings: Settings,
  info: Info,
  success: CircleCheck,
  warning: TriangleAlert,
  error: CircleAlert,
  close: X,
  plus: Plus,
  minus: Minus,
  more: Ellipsis,
  external: ExternalLink,
  newTab: AppWindow,
  list: List,
  tree: ListTree,
  collapse: ChevronsDownUp,
  links: ArrowLeftRight,
  theme: SunMoon,
  keyboard: Keyboard,
  plugin: Puzzle,
  library: Library,
  book: BookMarked,
  note: FileText,
  newNote: FilePlus,
  unknownFile: FileQuestionMark,
  fileArchive: FileArchive,
  globe: Globe,
  image: Image,
  imageOff: ImageOff,
  import: Import,
  grid: LayoutGrid,
  sync: FolderSync,
  reload: RotateCw,
  undo: RotateCcw,
  goBack: ArrowLeft,
  goForward: ArrowRight,
  stop: CircleStop,
  audio: AudioWaveform,
  video: Film,
  file: File,
  lock: Lock,
  check: Check,
  calendar: Calendar,
  grip: GripVertical,
  handle: GripHorizontal,
  expand: Maximize2,
  bold: Bold,
  italic: Italic,
  strike: Strikethrough,
  code: Code,
  link: Link,
  h1: Heading1,
  h2: Heading2,
  h3: Heading3,
  bullets: List,
  numbers: ListOrdered,
  tasks: ListTodo,
  quote: Quote,
  codeBlock: SquareCode,
  table: Table,
  rule: SeparatorHorizontal,
  diagram: Workflow,
  math: Sigma,
  copy: Copy,
  duplicate: CopyPlus,
  export: Download,
  move: FolderInput,
  merge: Merge,
  rename: Pencil,
  sparkles: Sparkles,
  tag: Tag,
  trash: Trash2,
  filter: Funnel,
  sliders: SlidersHorizontal,
  save: Save,
  subfolders: Layers,
  sort: ArrowUpDown,
  splitRight: Columns2,
  splitDown: Rows2,
  workspace: LayoutDashboard,
})

export type IconName = keyof typeof ICONS
export const ICON_NAMES = Object.keys(ICONS).filter((n): n is IconName => n in ICONS)

/** プラグインが用意したアイコン。src の SVG の形だけを使い、文字色で塗る */
export interface IconImage {
  src: string
}

/** 本体のアイコン名か、プラグインが用意したアイコン */
export type IconRef = IconName | IconImage

export interface IconProps {
  name: IconRef
  size?: number
  class?: string
  /** 文字と横に並べる。字面の高さに合わせて少し下げる */
  withText?: boolean
}

export function Icon(props: IconProps) {
  const size = () => props.size ?? 16
  const cls = () => [props.withText && styles.withText, props.class].filter(Boolean).join(' ') || undefined
  const glyph = () => (typeof props.name === 'string' ? props.name : undefined)
  const src = () => (typeof props.name === 'string' ? '' : props.name.src)
  return (
    <Show
      when={glyph()}
      fallback={
        // 本体のアイコンと同じく svg 要素にし、外から svg に付けた色や配置が効くようにする
        <svg
          width={size()}
          height={size()}
          class={[styles.image, cls()].filter(Boolean).join(' ')}
          style={{ 'mask-image': `url("${src()}")` }}
          aria-hidden="true"
        >
          <rect width="100%" height="100%" fill="currentColor" />
        </svg>
      }
    >
      {(name) => (
        <Dynamic
          component={ICONS[name()]}
          size={size()}
          strokeWidth={size() <= 14 ? 2 : size() >= 20 ? 1.5 : 1.75}
          class={cls()}
          aria-hidden="true"
        />
      )}
    </Show>
  )
}
