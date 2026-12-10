import { isTauri } from '@tauri-apps/api/core'
import { tauriBackend } from './tauri'
import type { Backend } from './types'

export type {
  Backend,
  Changed,
  Dropped,
  FileDrag,
  Imported,
  InspectSection,
  ItemFilter,
  ItemFilters,
  ItemPatch,
  JobStatus,
  LibraryState,
  ListDiff,
  Opened,
  Orphan,
  PluginWork,
  Saved,
  SavedPin,
  SavedTabs,
  TagDecisions,
  ThumbApplied,
  Trashed,
} from './types'

/** 動いている場所に合った窓口。開発中は、Tauri の外では見本を開く。見本はリリースビルドに含めない。 */
export async function pickBackend(): Promise<Backend> {
  if (import.meta.env.DEV && !isTauri()) return (await import('../dev/backend')).sampleBackend()
  return tauriBackend()
}
