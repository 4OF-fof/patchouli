import './tokens.css'

export { type BandHistory, type BandProps, type BandSibling, Band } from './Band/Band'
export {
  type BandSlots,
  type PageBarProps,
  type PageInfo,
  type PagePane,
  BandSlotsProvider,
  PageBar,
} from './Band/PageBar'
export { type CarryOptions, type DropTarget, startCarry, useDropTarget } from './carry/carry'
export { type Underlay, connect } from './connect'
export { type FrameProps, type SidebarSlot, Frame } from './Frame/Frame'
export { WindowButtons } from './Frame/WindowButtons'
export { type SidebarEntry, type SidebarProps, Sidebar } from './Sidebar/Sidebar'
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
export { type TabPaneProps, TabPane, useTabDim, useTabFocus } from './tabs/TabPane'
export { type TabSlots } from './tabs/row'
export { type TabEntry, type TabStripProps, TabStrip } from './tabs/TabStrip'
export { type WindowControls, nextPopout, rememberBackground, watchPopouts } from './window/controls'
export { DesktopWindow } from './window/DesktopWindow'
export { type PopoutProps, Popout } from './window/Popout'
export { viewportOf } from './window/viewport'
