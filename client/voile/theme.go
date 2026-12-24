package main

import (
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/kit"
)

type palette struct {
	stage, side, paper, card, line, ink, muted, accent, folder, danger, ok s.Color
	hover, accentSoft, tagBg                                               float32
	scrim                                                                  s.Color
}

var (
	darkPal = palette{
		stage: s.Oklch(0.191, 0, 0), side: s.Oklch(0.218, 0, 0), paper: s.Oklch(0.239, 0, 0), card: s.Oklch(0.269, 0, 0),
		line: s.Oklch(0.285, 0, 0), ink: s.Oklch(0.925, 0, 0), muted: s.Oklch(0.676, 0, 0),
		accent: s.Oklch(0.673, 0.035, 235), folder: s.Oklch(0.68, 0.075, 54), danger: s.Oklch(0.69, 0.13, 25), ok: s.Oklch(0.665, 0.09, 155),
		hover: 0.06, accentSoft: 0.18, tagBg: 0.14, scrim: s.RGBA(10, 10, 10, 0.62),
	}
	lightPal = palette{
		stage: s.Oklch(0.945, 0, 0), side: s.Oklch(0.965, 0, 0), paper: s.Oklch(0.99, 0, 0), card: s.Oklch(0.935, 0, 0),
		line: s.Oklch(0.92, 0, 0), ink: s.Oklch(0.307, 0, 0), muted: s.Oklch(0.523, 0, 0),
		accent: s.Oklch(0.52, 0.045, 235), folder: s.Oklch(0.529, 0.09, 55), danger: s.Oklch(0.54, 0.15, 25), ok: s.Oklch(0.508, 0.11, 155),
		hover: 0.05, accentSoft: 0.12, tagBg: 0.10, scrim: s.RGBA(0, 0, 0, 0.3),
	}
)

func both(f func(p palette) s.Color) s.Color { return s.LightDark(f(lightPal), f(darkPal)) }

var (
	cStage      = both(func(p palette) s.Color { return p.stage })
	cSide       = both(func(p palette) s.Color { return p.side })
	cPaper      = both(func(p palette) s.Color { return p.paper })
	cCard       = both(func(p palette) s.Color { return p.card })
	cLine       = both(func(p palette) s.Color { return p.line })
	cLineStrong = both(func(p palette) s.Color { return p.line.MixOklab(p.ink, 0.12) })
	cInk        = both(func(p palette) s.Color { return p.ink })
	cInk2       = both(func(p palette) s.Color { return p.ink.MixOklab(p.muted, 0.28) })
	cInk3       = both(func(p palette) s.Color { return p.ink.MixOklab(p.muted, 0.7) })
	cMuted      = both(func(p palette) s.Color { return p.muted })
	cFaint      = both(func(p palette) s.Color { return p.muted.MixOklab(p.paper, 0.34) })
	// cLabel は右の列の欄の名前
	cLabel      = both(func(p palette) s.Color { return p.ink.MixOklab(p.muted, 0.625) })
	cAccent     = both(func(p palette) s.Color { return p.accent })
	cAccentSoft = both(func(p palette) s.Color { return p.accent.Alpha(p.accentSoft) })
	cAccentInk  = both(func(p palette) s.Color { return p.accent.MixOklab(p.ink, 0.63) })
	cFolder     = both(func(p palette) s.Color { return p.folder })
	cDanger     = both(func(p palette) s.Color { return p.danger })
	cOk         = both(func(p palette) s.Color { return p.ok })
	cHover      = both(func(p palette) s.Color { return p.ink.Alpha(p.hover) })
	// cChosen は切り替えで選んでいるものの地
	cChosen     = both(func(p palette) s.Color { return p.ink.Alpha(0.115) })
	cTagBg      = both(func(p palette) s.Color { return p.accent.Alpha(p.tagBg) })
	cTagLine    = both(func(p palette) s.Color { return p.accent.MixOklab(p.paper, 0.43) })
	cTagInk     = both(func(p palette) s.Color { return p.accent.MixOklab(p.ink, 0.85) })
	cFolderBg   = both(func(p palette) s.Color { return p.folder.Alpha(p.tagBg) })
	cFolderLine = both(func(p palette) s.Color { return p.folder.MixOklab(p.paper, 0.5) })
	cFolderInk  = both(func(p palette) s.Color { return p.folder.MixOklab(p.ink, 0.64) })
	cScrim      = both(func(p palette) s.Color { return p.scrim })
	cOverlay    = both(func(p palette) s.Color { return p.stage.Alpha(0.72) })
	cOverVideo  = both(func(p palette) s.Color { return p.stage.Alpha(0.9) })
	cRecess     = both(func(p palette) s.Color { return p.stage.MixOklab(p.card, 0.45) })
)

const (
	wSidebar = 240
	hToolbar = 46
	hRow     = 26
	hSideRow = 28
	hControl = 28
	wLabel   = 84
	wDetail  = 320
	// wScrollbar は一覧の右の端で、スクロールバーのために空ける幅
	wScrollbar = 6
	rowTarget  = 140
	// 一覧の行の高さは rowLeast〜rowMost を rowStep ずつ変える
	rowLeast   = 80
	rowMost    = 320
	rowStep    = 30
	wRowSlider = 100
	gapGrid    = 8
	padGrid    = 16
	// padPanel と padDialog はポップオーバーとダイアログの余白。中で送る一覧は右の余白まで広げ、スクロールバーを面の右端に出す。
	// つまみは端から 3〜9 に出るので、行は 10 以上空ける
	padPanel  = 10
	padDialog = 20

	fsTiny    = 11
	fsMeta    = 12
	fsControl = 13
	fsBody    = 14
	fsTitle   = 15
	fsName    = 18

	rSm     = 4
	rMd     = 6
	rLg     = 6
	rDialog = 8
)

func newTheme(p palette, base *ui.Theme) *ui.Theme {
	t := *base
	t.Background = p.paper
	t.Surface = p.paper
	t.SurfaceHover = p.paper.MixOklab(p.ink, 0.06)
	t.SurfacePressed = p.paper.MixOklab(p.ink, 0.1)
	t.Border = p.line.MixOklab(p.ink, 0.12)
	t.BorderStrong = p.line.MixOklab(p.ink, 0.3)
	t.Text = p.ink
	t.TextMuted = p.muted
	t.Accent = p.accent
	t.AccentHover = p.accent.MixOklab(p.ink, 0.12)
	t.AccentPressed = p.accent.MixOklab(p.paper, 0.12)
	t.AccentText = p.paper
	t.Danger = p.danger
	t.Warning = p.folder
	t.Success = p.ok
	t.Selection = p.accent.Alpha(0.35)
	t.Focus = p.accent
	t.Radius = rMd
	t.FontSize = fsBody
	return &t
}

var (
	lightTheme = newTheme(lightPal, ui.LightTheme())
	darkTheme  = newTheme(darkPal, ui.DarkTheme())
)

// ease は動きの曲線。すぐに動き出して、弾まずに止まる
var ease = ui.CubicBezier(0.2, 0.8, 0.2, 1)

// moveLift は押せる面とポップオーバー、moveOpen はダイアログ、moveSoft は列と段の開閉、moveFly は画像が別の場所へ移る動き
var (
	moveSoft  = ui.Animation{Duration: 140 * time.Millisecond, Ease: ease}
	moveLift  = ui.Animation{Duration: 110 * time.Millisecond, Ease: ease}
	moveOpen  = ui.Animation{Duration: 120 * time.Millisecond, Ease: ease}
	moveFly   = ui.Animation{Duration: 170 * time.Millisecond, Ease: ease}
	fadeQuick = ui.Animation{Duration: 90 * time.Millisecond, Ease: ui.EaseOut}
	fadePage  = ui.Animation{Duration: 120 * time.Millisecond, Ease: ui.EaseInOut}
)

// 出入りと入れ替わりの動き。新しい部品もここから選んで付ける。
var (
	// faceMotion は押せる面の色と大きさの変化
	faceMotion = ui.Animate(&ui.Transition{Animation: moveLift})
	// fadeSwap は同じ場所で入れ替わる中身
	fadeSwap = s.Of(ui.Animate(&ui.Transition{Animation: fadeQuick, Opacity: true}), s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0)))
	// pageSwap は場所を移ったときのページ
	pageSwap = coverSwap(cPaper)
	// popIn は 1 つずつ増えたり減ったりする札やボタン。残った部品は新しい場所へ滑る
	popIn = s.Of(ui.Animate(&ui.Transition{Animation: moveLift, Colors: true, Opacity: true, Pose: true, Position: true}),
		s.Enter(s.Opacity(0), s.Scale(0.9)), s.Exit(s.Opacity(0), s.Scale(0.9)))
	// foldIn は上下に並ぶ行や段。高さを取りながら開き、続く中身を押し下げる
	foldIn = s.Of(ui.Animate(&ui.Transition{Animation: moveSoft, Colors: true, Opacity: true, Pose: true}),
		s.Enter(s.Opacity(0), s.Collapse(true)), s.Exit(s.Opacity(0), s.Collapse(true)))
	// slide は隣の部品の幅や並びが変わったときに場所だけが動く部品
	slide = ui.Animate(&ui.Transition{Animation: moveLift, Position: true})
	// dialogIn はウィンドウの中央に重ねるダイアログ
	dialogIn = s.Of(ui.Animate(&ui.Transition{Animation: moveLift, Opacity: true, Pose: true, ExitDuration: fadeQuick.Duration}),
		s.Enter(s.Opacity(0), s.Y(8), s.Scale(0.97)), s.Exit(s.Opacity(0), s.Scale(0.97)))

	swapText = ui.ContentTransition{Animation: fadeQuick}
	rollText = ui.ContentTransition{Numeric: true, Animation: moveLift}
)

// coverSwap は地が bg の面の入れ替わり。前の面を敷いたまま次を上に出し、覆い終えてから前を外す。前を薄くしながら出すと、地が透けて明滅する
func coverSwap(bg s.Color) s.Attr {
	return s.Of(s.Background(bg), ui.Animate(&ui.Transition{
		Animation: fadePage, ExitDelay: fadePage.Duration, ExitDuration: time.Millisecond, Opacity: true,
	}), s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0)))
}

// popupIn はボタンに付けて開くメニューとポップオーバー。side はボタンのどちら側に出すか。
func popupIn(side ui.Side) s.Attr {
	from := float32(-6)
	if side == ui.SideTop {
		from = 6
	}
	return s.Of(ui.Animate(&ui.Transition{Animation: moveLift, Opacity: true, Pose: true, ExitDuration: fadeQuick.Duration, Flip: true}),
		s.Enter(s.Opacity(0), s.Y(from), s.Scale(0.98)), s.Exit(s.Opacity(0), s.Y(from/2)))
}

var (
	fill    = kit.Full
	absFill = kit.AbsFill
	rowC    = kit.RowC
	center  = kit.Center
	oneLine = kit.OneLine

	// ホバーの地は押せる面に 1 枚だけ付ける。面や札の中で押せる部品（展開の矢印など）は pressPart にして色だけを変え、地を重ねない。
	// どちらも文字色を部品に持たせる。親から継いだ色のままだと、ホバーを外したときに文字色が透明を経て戻り、一瞬消える
	pressFace  = s.Of(s.Cursor(s.CursorPointer), s.Hover(s.Background(cHover), s.TextColor(cInk)), faceMotion)
	pressPart  = s.Of(s.Cursor(s.CursorPointer), s.Hover(s.TextColor(cInk)), faceMotion)
	chosenFace = s.Of(s.Background(cAccentSoft), s.Hover(s.Background(cAccentSoft)))

	iconButton = s.Of(s.Width(hControl), s.Height(hControl), s.Radius(rMd), center, s.NoShrink(true),
		s.TextColor(cInk3), pressFace, s.Pressed(s.Background(cHover), s.Scale(0.97)))
	iconButtonOn = s.Of(chosenFace, s.TextColor(cAccentInk), s.Hover(s.TextColor(cAccentInk)))

	tagChip = s.Of(rowC, s.Gap(4), s.Height(22), s.Padding(0, 8), s.Radius(rMd), s.FontSize(fsMeta), s.NoShrink(true),
		s.Background(cTagBg), s.BorderWidth(1), s.BorderColor(cTagLine), s.TextColor(cTagInk), oneLine)
	folderChip  = s.Of(tagChip, s.Background(cFolderBg), s.BorderColor(cFolderLine), s.TextColor(cFolderInk))
	suggestChip = s.Of(tagChip, s.Background(s.Transparent), s.BorderStyle(s.Dashed), s.TextColor(cInk2), s.Cursor(s.CursorPointer),
		s.Hover(s.Background(cTagBg), s.TextColor(cTagInk)), s.Pressed(s.Scale(0.96)), popIn)

	kbd = s.Of(s.Height(18), s.Padding(0, 5), s.Radius(rSm), center, s.FontSize(fsTiny), s.TextColor(cMuted),
		s.BorderWidth(1), s.BorderColor(cLineStrong), s.Background(cPaper))
)

const pinHead = `d="M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9a2 2 0 0 1-1.1-1.7V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>`

var (
	icGrid      = svgIcon(`<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>`)
	icInbox     = kit.IcInbox
	icClock     = kit.IcClock
	icMore      = svgIcon(`<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="2.6"/>`)
	icTrash     = kit.IcTrash
	icFolder    = kit.IcFolder
	icOpenDir   = kit.IcOpenDir
	icSmart     = svgIcon(`<path d="M3 6h6l2 2h10v4M3 6v13h8"/><circle cx="17" cy="17" r="2.2"/><path d="M17 12.5v2M17 19.5v2M12.8 17h1.8M19.4 17h1.8M14 14l1.3 1.3M18.7 18.7 20 20M20 14l-1.3 1.3M15.3 18.7 14 20"/>`)
	icTag       = kit.IcTag
	icLock      = kit.IcLock
	icChevR     = kit.IcChevR
	icChevD     = kit.IcChevD
	icChevL     = kit.IcChevL
	icChevUD    = kit.IcChevUD
	icClose     = kit.IcClose
	icSettings  = kit.IcSettings
	icSidebar   = kit.IcSidebar
	icInfo      = kit.IcAside
	icPlus      = kit.IcPlus
	icNote      = kit.IcNote
	icImage     = kit.IcImage
	icVideo     = svgIcon(`<rect x="2.5" y="6" width="13.5" height="12" rx="2.5"/><path d="m22 8-6 4 6 4z"/>`)
	icAudio     = svgIcon(`<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>`)
	icFile      = kit.IcFile
	icLost      = svgIcon(`<path d="M14.5 2.5H6.5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7.5z"/><path d="M10 10.3a2.1 2.1 0 1 1 2.9 2c-.6.3-.9.7-.9 1.4M12 17h.01"/>`)
	icPlay      = kit.IcPlay
	icPause     = solidIcon(`<rect x="7" y="5.5" width="3.5" height="13" rx="1"/><rect x="13.5" y="5.5" width="3.5" height="13" rx="1"/>`)
	icArchive   = kit.IcArchive
	icPlug      = kit.IcPlug
	icKey       = kit.IcKey
	icAlert     = kit.IcAlert
	icSearch    = kit.IcSearch
	icSpark     = svgIcon(`<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/>`)
	icExternal  = kit.IcExternal
	icGlobe     = kit.IcGlobe
	icLink      = kit.IcLink
	icReload    = kit.IcReload
	icCheck     = kit.IcCheck
	icZoomIn    = svgIcon(`<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/>`)
	icZoomOut   = svgIcon(`<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3M8 11h6"/>`)
	icFull      = svgIcon(`<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/>`)
	icFullEnd   = svgIcon(`<path d="M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3"/>`)
	icVolume    = kit.IcVolume
	icMuted     = kit.IcMuted
	icRepeat    = svgIcon(`<path d="m17 2 4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3"/>`)
	icMinus     = kit.IcMinus
	icMove      = svgIcon(`<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z"/><path d="M9 13h6M13 10.5l2.5 2.5-2.5 2.5"/>`)
	icEdit      = kit.IcEdit
	icUndo      = kit.IcUndo
	icImport    = svgIcon(`<path d="M12 3v12M7 10l5 5 5-5"/><path d="M5 21h14"/>`)
	icHeading1  = svgIcon(`<path d="M4 6v12M12 6v12M4 12h8M16.5 10.5l3-2V18"/>`)
	icHeading2  = svgIcon(`<path d="M4 6v12M12 6v12M4 12h8M16.5 11a2.3 2.3 0 1 1 4.2 1.4L16.5 18h4.6"/>`)
	icHeading3  = svgIcon(`<path d="M4 6v12M12 6v12M4 12h8M16.6 9.4a2.2 2.2 0 1 1 2.1 3.2 2.5 2.5 0 1 1-2.4 3.6"/>`)
	icBullets   = svgIcon(`<path d="M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01"/>`)
	icNumbers   = svgIcon(`<path d="M10 6h11M10 12h11M10 18h11M3.5 5 5 4v5M3.5 14.6a1.5 1.5 0 1 1 2.6 1L3.5 19h3"/>`)
	icTasks     = svgIcon(`<rect x="3" y="4.5" width="6" height="6" rx="1.5"/><path d="m3.5 17 2 2 3.5-4M13 6h8M13 12h8M13 18h8"/>`)
	icQuote     = svgIcon(`<path d="M4 5v14M9 7h12M9 12h12M9 17h7"/>`)
	icCodeBlock = svgIcon(`<rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="m10 9-3 3 3 3M14 9l3 3-3 3"/>`)
	icTable     = svgIcon(`<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9.5h18M3 15h18M10 4v16"/>`)
	icMath      = svgIcon(`<path d="M18 7V5a1 1 0 0 0-1-1H6.5a.5.5 0 0 0-.4.8l4.5 6a2 2 0 0 1 0 2.4l-4.5 6a.5.5 0 0 0 .4.8H17a1 1 0 0 0 1-1v-2"/>`)
	icDiagram   = svgIcon(`<rect x="3" y="3" width="8" height="8" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect x="13" y="13" width="8" height="8" rx="2"/>`)
	icBold      = svgIcon(`<path d="M7 4.5h6a3.75 3.75 0 0 1 0 7.5H7zM7 12h7a3.75 3.75 0 0 1 0 7.5H7z"/>`)
	icItalic    = svgIcon(`<path d="M18 4.5h-7M13 19.5H6M14.5 4.5l-5 15"/>`)
	icStrike    = svgIcon(`<path d="M4 12h16M17 7.5C16.5 5.6 14.7 4.5 12 4.5c-2.8 0-4.8 1.4-4.8 3.7 0 .9.3 1.7.9 2.3M7 16.5c.6 1.9 2.4 3 5 3 2.8 0 4.8-1.4 4.8-3.7 0-.6-.1-1.2-.4-1.6"/>`)
	icCode      = kit.IcCode
	icSort      = svgIcon(`<path d="m3 16 4 4 4-4"/><path d="M7 20V4"/><path d="M11 4h10"/><path d="M11 8h7"/><path d="M11 12h4"/>`)
	icFilter    = kit.IcFilter
	icPin       = svgIcon(`<path d="M12 17v5"/><path ` + pinHead)
	icPinOn     = svgIcon(`<path d="M12 17v5"/><path fill="currentColor" ` + pinHead)
	icTray      = svgIcon(`<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65M22 12.65l-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>`)
)

// segmented は横並びの切り替え。選んでいるものだけ地を明るくする。幅を広げて置いたときは余りを選択肢に分ける。
func segmented(sel *ui.Signal[int], labels ...string) *ui.ChoiceElement {
	el := ui.Segmented(sel, labels...)
	el.Style(s.Height(hControl), s.Padding(2), s.Gap(0), s.Radius(rMd), s.BorderWidth(1), s.BorderColor(cLineStrong), s.Background(s.Transparent), s.FontSize(fsControl))
	for i := range labels {
		el.Choice(i).Style(s.Grow(1), s.Basis(s.Auto), s.Justify(s.Center), s.Padding(0, 10), s.Radius(rSm), s.TextColor(cInk3), s.Hover(s.Background(s.Transparent), s.TextColor(cInk)), s.Pressed(s.Background(cHover)),
			s.Checked(s.Background(cChosen), s.TextColor(cInk), s.Shadow(s.BoxShadow{})))
	}
	return el
}

// 骨組みの部品（sdk/kit）を、アプリの中での名前で使う。
var (
	svgIcon   = kit.LineIcon
	solidIcon = kit.SolidIcon
	libColor  = kit.LibColor

	// paneGlide は列の開閉で左右の端が動く面。一覧のように中の部品が Match で動くものは、祖先ごと動かすと 2 重にずれるので paneStill を使う。
	// 幅が中身の文字で決まる部品に付けると、文字が変わるたびに幅が遅れて追いつき途中で省略されるので、残りの幅いっぱいに広げて付ける。
	paneGlide = ui.Transition{Animation: moveSoft, Position: true, Width: true}

	travelKeys = kit.TravelKeys
	travelTips = kit.TravelTips
)
