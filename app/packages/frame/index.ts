import './tokens.css'

export { type BandHistory, type BandProps, type BandSibling, Band } from './Band/Band'
export { type BandSlots, type PageBarProps, BandSlotsProvider, PageBar } from './Band/PageBar'
export { type Underlay, connect } from './connect'
export { type FrameProps, type SidebarSlot, Frame } from './Frame/Frame'
export { WindowButtons } from './Frame/WindowButtons'
export { type SideSlot, PageSide, SideSlotProvider, createSideSlot } from './Sidebar/PageSide'
export { type SidebarEntry, type SidebarProps, type SidebarView, Sidebar } from './Sidebar/Sidebar'
export { type DockAt, dockOn, within } from './split/dock'
export { type PaneMenuProps, type PaneMove, PaneHint, PaneMenu } from './split/PaneMenu'
export { type PaneToolsProps, PaneTools } from './split/PaneTools'
export { type SeamsProps, Seams } from './split/Seams'
export {
  type Pane,
  type Space,
  activated,
  besideAll,
  besidePane,
  intoPane,
  isSplit,
  movedInPane,
  paneBeside,
  panesOf,
  paneWith,
  resizedIn,
  soleSpace,
  spread,
  swappedIn,
  tabsOf,
  withoutTab,
} from './split/spaces'
export {
  type PaneDir,
  type Rect,
  type SplitNode,
  type SplitSide,
  leaves,
  neighborOf,
  parseSplit,
  rectsOf,
  savedSplit,
} from './split/split'
export { Stage } from './split/Stage'
export { PaneHead } from './tabs/PaneHead'
export { type TabGripProps, TabGrip } from './tabs/TabGrip'
export { type TabAction } from './tabs/TabMenu'
export { type TabPaneProps, TabPane, useTabActive, useTabDim, useTabFocus, useTabShown } from './tabs/TabPane'
export { type TabSlots } from './tabs/row'
export { type TabEntry, type TabStripProps, TabStrip } from './tabs/TabStrip'
export { type WindowControls, nextPopout, rememberBackground, watchPopouts } from './window/controls'
export { DesktopWindow } from './window/DesktopWindow'
export { type PopoutProps, Popout } from './window/Popout'
export { viewportOf, watchViewport } from './window/viewport'
