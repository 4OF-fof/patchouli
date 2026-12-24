package kit

import (
	"math"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

const (
	// HTitle は上の帯、HRow は右の列の箱の行、HSide は左の列の行、HControl はボタンと欄、HMain は右の列の下端の主の操作、HList は一覧の行、HFoot は左の列の下端の行の高さ
	HTitle   = 46
	HRow     = 26
	HSide    = 28
	HSideBig = 44
	HControl = 28
	HSmall   = 24
	HTag     = 22
	HMain    = 34
	HList    = 36
	HFoot    = 44
	WSide    = 240
	WAside   = 360
	// WMainMin は右の列を広げても真ん中に残す幅
	WMainMin = 360
	WGrip    = 6

	// WLabel は右の列の欄の名前の幅。長い名前は広げて出す
	WLabel = 84

	PadDialog = 24

	FsName    = 18
	FsTitle   = 15
	FsBody    = 14
	FsControl = 13
	FsMeta    = 12
	FsTiny    = 11

	RSm     = 4
	RMd     = 6
	RField  = 6
	RLg     = 6
	RDialog = 8

	// Font は文字の書体。左から順に、その文字を持つものを使う
	Font = "Inter, Noto Sans JP, system-ui"
)

// ease は動きの曲線。すぐに動き出して、弾まずに止まる
var ease = ui.CubicBezier(0.2, 0.8, 0.2, 1)

// 動きの長さ。MoveLift は押せる面とポップオーバー、MoveOpen はダイアログ、MoveSoft は列と段の開閉、MoveFly は画像が別の場所へ移る動き
var (
	MoveLift  = ui.Animation{Duration: 110 * time.Millisecond, Ease: ease}
	MoveOpen  = ui.Animation{Duration: 120 * time.Millisecond, Ease: ease}
	MoveSoft  = ui.Animation{Duration: 140 * time.Millisecond, Ease: ease}
	MoveFly   = ui.Animation{Duration: 170 * time.Millisecond, Ease: ease}
	FadeQuick = ui.Animation{Duration: 90 * time.Millisecond, Ease: ui.EaseOut}

	// FaceMotion は押せる面の色と大きさの変化
	FaceMotion = ui.Animate(&ui.Transition{Animation: MoveLift})
	// FadeSwap は同じ場所で入れ替わる中身
	FadeSwap = s.Of(ui.Animate(&ui.Transition{Animation: FadeQuick, Opacity: true}), s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0)))
	// PopIn は 1 つずつ増えたり減ったりする札やボタン。残った部品は新しい場所へ滑る
	PopIn = s.Of(ui.Animate(&ui.Transition{Animation: MoveLift, Colors: true, Opacity: true, Pose: true, Position: true}),
		s.Enter(s.Opacity(0), s.Scale(0.9)), s.Exit(s.Opacity(0), s.Scale(0.9)))
	// FoldIn は上下に並ぶ行や段。高さを取りながら開き、続く中身を押し下げる
	FoldIn = s.Of(ui.Animate(&ui.Transition{Animation: MoveSoft, Colors: true, Opacity: true, Pose: true}),
		s.Enter(s.Opacity(0), s.Collapse(true)), s.Exit(s.Opacity(0), s.Collapse(true)))

	SwapText = ui.ContentTransition{Animation: FadeQuick}
	RollText = ui.ContentTransition{Numeric: true, Animation: MoveLift}
)

// PopupIn はボタンに付けて開くメニューとポップオーバー。side はボタンのどちら側に出すか。
func PopupIn(side ui.Side) s.Attr {
	from := float32(-6)
	if side == ui.SideTop {
		from = 6
	}
	return s.Of(ui.Animate(&ui.Transition{Animation: MoveLift, Opacity: true, Pose: true, ExitDuration: FadeQuick.Duration, Flip: true}),
		s.Enter(s.Opacity(0), s.Y(from), s.Scale(0.98)), s.Exit(s.Opacity(0), s.Y(from/2)))
}

var (
	Full    = s.Of(s.Width(s.Fill), s.Height(s.Fill))
	AbsFill = s.Of(s.Position(s.Absolute), s.Top(0), s.Right(0), s.Bottom(0), s.Left(0))
	RowC    = s.Of(s.Direction(s.Horizontal), s.Align(s.Center))
	Center  = s.Of(s.Align(s.Center), s.Justify(s.Center))
	OneLine = s.SingleLine(true)
	Mono    = s.Of(s.Font("monospace"), s.FontSize(FsControl))

	// PressFace はホバーの地を付ける押せる面。面や札の中で押せる部品は PressPart にして色だけを変え、地を重ねない。
	// どちらも文字色を部品に持たせる。親から継いだ色のままだと、ホバーを外したときに文字色が透明を経て戻り、一瞬消える
	PressFace  = s.Of(s.Cursor(s.CursorPointer), s.Hover(s.Background(Hover), s.TextColor(Ink)), FaceMotion)
	PressPart  = s.Of(s.Cursor(s.CursorPointer), s.Hover(s.TextColor(Ink)), FaceMotion)
	ChosenFace = s.Of(s.Background(AccentSoft), s.Hover(s.Background(AccentSoft)))

	IconButton = s.Of(s.Width(HControl), s.Height(HControl), s.Radius(RField), Center, s.NoShrink(true),
		s.TextColor(Ink3), PressFace, s.Pressed(s.Background(Hover), s.Scale(0.96)))
	IconButtonSmall = s.Of(IconButton, s.Width(HSmall), s.Height(HSmall), s.Radius(RSm))
	IconButtonOn    = s.Of(ChosenFace, s.TextColor(AccentInk), s.Hover(s.TextColor(AccentInk)))

	TextButton = s.Of(RowC, s.Gap(6), s.Height(HControl), s.Padding(0, 11), s.Radius(RField), s.NoShrink(true), s.BorderWidth(1), s.BorderColor(LineStrong),
		s.FontSize(FsControl), s.FontWeight(s.Medium), s.TextColor(Ink), s.Background(Transparent), s.Cursor(s.CursorPointer), OneLine,
		s.Hover(s.Background(FillStrong)), s.Pressed(s.Background(FillHover), s.Scale(0.98)),
		s.Disabled(s.Background(Transparent), s.Cursor(s.CursorDefault)), FaceMotion)
	PrimaryButton = s.Of(TextButton, s.Background(Accent), s.BorderColor(Transparent), s.TextColor(Paper), s.FontWeight(s.Semibold),
		s.Hover(s.Background(Accent.MixOklab(Paper, 0.12))), s.Pressed(s.Background(Accent.MixOklab(Paper, 0.2))),
		s.Disabled(s.Background(FillStrong), s.TextColor(Ink)))
	DangerButton = s.Of(TextButton, s.TextColor(Danger), s.BorderColor(Transparent), s.Background(DangerSoft), s.Hover(s.Background(Danger.Alpha(0.2))), s.Pressed(s.Background(Danger.Alpha(0.2))),
		s.Disabled(s.Background(DangerSoft)))
	// MainButton は右の列の下端の主の操作に重ねる
	MainButton = s.Of(s.Height(HMain), s.Justify(s.Center), s.Width(s.Fill))

	TagChip = s.Of(RowC, s.Gap(4), s.Height(HTag), s.Padding(0, 8), s.Radius(RMd), s.FontSize(FsMeta), s.NoShrink(true),
		s.Background(TagBg), s.BorderWidth(1), s.BorderColor(TagLine), s.TextColor(TagInk), OneLine)

	// InputBox は入力欄
	InputBox = s.Of(s.Radius(RField), s.Background(Transparent), s.BorderWidth(1), s.BorderColor(LineStrong),
		s.Hover(s.BorderColor(Faint)), s.Focused(s.BorderColor(Accent)), s.Height(HControl), s.FontSize(FsControl), s.TextColor(Ink))
)

// BesideText は文字の横に置くアイコンとスピナーの大きさと位置。text は横の文字の書式、size は大きさ。
// 文字は基準線を画素に合わせて描かれるため、アイコンを基準線から整数の距離に置き、行が画素の途中にあっても文字と同じに丸められるようにする。
// 箱の高さを文字の行と同じにして行の中での位置をそろえ、中心を日本語の文字の濃さの中心（基準線から文字の大きさの 0.37 倍上）に合わせる。
func BesideText(text s.Attr, size float32) s.Attr {
	return s.Dynamic(func() s.Attr {
		l := ui.ShapeText("画", text, 0)
		line := l.Lines[0]
		top := line.Baseline - float32(math.Round(float64(0.37*l.Params.Style.Size+size/2)))
		return s.Of(s.FontSize(size), s.Width(size), s.Height(size), s.NoShrink(true), s.Margin(top, 0, line.Height-size-top, 0))
	})
}

var (
	MetaIcon    = BesideText(s.FontSize(FsMeta), FsMeta+1)
	ControlIcon = BesideText(s.FontSize(FsControl), FsControl+1)
	BodyIcon    = BesideText(s.FontSize(FsBody), FsBody+1)
	HeadIcon    = BesideText(s.FontSize(FsControl), FsControl+3)
)
