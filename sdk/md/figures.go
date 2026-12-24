package md

import (
	"fmt"
	"math"
	"regexp"
	"strings"
	"sync"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/4OF-fof/patchouli/sdk/md/figure"
)

// Syntax はノートで読む記法。
const Syntax = parser.GFM | parser.ExtMath | parser.ExtDollarMath

type figureKind int

const (
	figureNone figureKind = iota
	// figureInline は文中の数式、figureMath は行を立てる数式、figureDiagram は mermaid の図
	figureInline
	figureMath
	figureDiagram
)

// figureOf はコードブロックの言語で描くもの。
func figureOf(lang string) figureKind {
	switch strings.ToLower(lang) {
	case "math":
		return figureMath
	case "mermaid":
		return figureDiagram
	}
	return figureNone
}

type figureKey struct {
	kind figureKind
	src  string
}

// drawnFigure は描いた数式か図。大きさは、数式ではまわりの文字の大きさを 1 とした割合で、図では DIP。
type drawnFigure struct {
	svg                  *ui.SVG
	width, height, depth float32
	// colored は SVG の色のまま描くか。そうでなければ文字の色で塗る
	colored bool
	// problem は描けなかった理由
	problem string
	used    time.Time
}

const (
	figureLimit = 3 * time.Second
	// figureMax は描いたものを覚えておく数で、figureKeep はこれを越えても捨てない時間
	figureMax  = 400
	figureKeep = 5 * time.Minute
	// figurePixels は 1 つの辺に描ける大きさの上限
	figurePixels = 4096
)

// figures は数式と図を裏で描いて覚えておく。画面のスレッドから使う。
type figures struct {
	post    func(func())
	draw    func(figureKey) *drawnFigure
	drawn   map[figureKey]*drawnFigure
	version *ui.Signal[int]
	// asked は描くのを頼んであるもの
	asked map[figureKey]bool
	// lines は数式と図の、描くのを待っている列。JavaScript の部品が別なので、別々に進める
	lines [2]figureLine
}

type figureLine struct {
	mu      sync.Mutex
	waiting []figureKey
	running bool
}

func newFigures(post func(func()), draw func(figureKey) *drawnFigure) *figures {
	return &figures{post: post, draw: draw, drawn: map[figureKey]*drawnFigure{}, asked: map[figureKey]bool{}, version: ui.NewSignal(0)}
}

// get は描いたもの。まだなければ描き始めて nil を返し、描けたら version が変わる。
func (f *figures) get(kind figureKind, src string) *drawnFigure {
	key := figureKey{kind, src}
	if d := f.drawn[key]; d != nil {
		d.used = time.Now()
		return d
	}
	if !f.asked[key] {
		f.asked[key] = true
		l := &f.lines[0]
		if kind == figureDiagram {
			l = &f.lines[1]
		}
		l.mu.Lock()
		l.waiting = append(l.waiting, key)
		if !l.running {
			l.running = true
			go f.work(l)
		}
		l.mu.Unlock()
	}
	return nil
}

// work は待っているものを描く。1 つずつ知らせると、そのたびに画面を組み直すので、まとめて渡す。
func (f *figures) work(l *figureLine) {
	done := map[figureKey]*drawnFigure{}
	at := time.Now()
	hand := func() {
		got := done
		done, at = map[figureKey]*drawnFigure{}, time.Now()
		f.post(func() { f.take(got) })
	}
	for {
		l.mu.Lock()
		if len(l.waiting) == 0 {
			l.running = false
			l.mu.Unlock()
			hand()
			return
		}
		key := l.waiting[0]
		l.waiting = l.waiting[1:]
		l.mu.Unlock()
		done[key] = f.draw(key)
		if time.Since(at) > 50*time.Millisecond {
			hand()
		}
	}
}

func (f *figures) take(got map[figureKey]*drawnFigure) {
	if len(got) == 0 {
		return
	}
	now := time.Now()
	for key, d := range got {
		d.used = now
		f.drawn[key] = d
		delete(f.asked, key)
	}
	if len(f.drawn) > figureMax {
		for key, d := range f.drawn {
			if now.Sub(d.used) > figureKeep {
				delete(f.drawn, key)
			}
		}
	}
	f.version.Set(f.version.Peek() + 1)
}

var (
	svgRoot   = regexp.MustCompile(`^<svg\b[^>]*>`)
	plainFill = regexp.MustCompile(`(?:fill|stroke)="(?:currentColor|none|transparent)"`)
	anyFill   = regexp.MustCompile(`(?:fill|stroke)="|(?:fill|stroke|color):`)
)

func (st *Set) draw(key figureKey) *drawnFigure {
	var f figure.Figure
	var err error
	style := st.mathStyle
	if key.kind == figureDiagram {
		f, err = figure.Diagram(key.src, figureLimit)
		style = st.diagramStyle
	} else {
		f, err = figure.Math(key.src, key.kind == figureMath, figureLimit)
	}
	if err != nil {
		return &drawnFigure{problem: shortProblem(err.Error())}
	}
	// 日本語などの文字は text になる。Painter.Icon は text のある SVG を描くと止まるので、色を使っていなくても SVG の色で描く
	colored := key.kind == figureDiagram || strings.Contains(f.SVG, "<text") || anyFill.MatchString(plainFill.ReplaceAllString(f.SVG, ""))
	if at := svgRoot.FindStringIndex(f.SVG); at != nil {
		f.SVG = f.SVG[:at[1]] + style + f.SVG[at[1]:]
	}
	svg, err := ui.ParseSVG([]byte(f.SVG))
	if err != nil {
		return &drawnFigure{problem: err.Error()}
	}
	return &drawnFigure{svg: svg, width: f.Width, height: f.Height, depth: f.Depth, colored: colored}
}

// shortProblem は誤りの文を 1 行にする。図の誤りは元の文字と位置の印を間に挟むので、最初と最後の行だけを残す。
func shortProblem(text string) string {
	lines := strings.Split(strings.TrimSpace(text), "\n")
	if len(lines) == 1 {
		return lines[0]
	}
	return strings.TrimSpace(lines[0]) + " " + strings.TrimSpace(lines[len(lines)-1])
}

// styles は、数式と図を今の配色で出すためのスタイルを作る。
func (st *Set) styles() {
	of := func(css func(p FigureColors) string) string {
		return "<style>svg{" + css(st.look.Light) + "}@media (prefers-color-scheme:dark){svg{" + css(st.look.Dark) + "}}</style>"
	}
	st.mathStyle = of(func(p FigureColors) string { return "color:" + hexColor(p.Ink) })
	st.diagramStyle = of(func(p FigureColors) string {
		return fmt.Sprintf("--pele-bg:%s;--pele-fg:%s;--pele-muted:%s;--pele-line:%s;--pele-surface:%s;--pele-surface-alt:%s;--pele-border:%s;--pele-accent:%s;--pele-font:system-ui;--pele-radius:%gpx",
			hexColor(p.Paper), hexColor(p.Ink), hexColor(p.Muted), hexColor(p.Line), hexColor(p.Side), hexColor(p.Card), hexColor(p.Border), hexColor(p.Accent), st.look.RadiusSm)
	})
}

func hexColor(c s.Color) string {
	c = c.SRGB()
	return fmt.Sprintf("#%02x%02x%02x", c.R, c.G, c.B)
}

// paint は r に描く。colored でなければ c で塗る。
func (d *drawnFigure) paint(p *ui.Painter, r ui.Rect, c s.Color) {
	// 画素の数に切り捨てられると、縦横の比を保つために全体が縮むので、切り上げておく
	px := p.Scale()
	snap := func(v float32, to func(float64) float64) float32 { return float32(to(float64(v*px))) / px }
	r = ui.Rect{X: snap(r.X, math.Round), Y: snap(r.Y, math.Round), W: snap(r.W, math.Ceil), H: snap(r.H, math.Ceil)}
	if d.colored {
		p.Image(d.svg, r, ui.Contain)
	} else {
		p.Icon(d.svg, r, c)
	}
}

// size は、文字の大きさが em の所で描く大きさ。scale は画面の拡大率で、描ける大きさを越えるものは縮める。
func (d *drawnFigure) size(kind figureKind, em, scale float32) (w, h float32) {
	w, h = d.width, d.height+d.depth
	if kind != figureDiagram {
		w, h = w*em, h*em
	}
	if by := (figurePixels - 2) / (max(w, h, 1) * max(scale, 1)); by < 1 {
		w, h = w*by, h*by
	}
	return w, h
}

// figure は行を立てる数式か図。src が変わると、描き直すまで前のものを出しておく。
// writing は元の文字を書いているところか。元の文字がすぐ上にあるので、誤りは理由だけを出す。
func (st *Set) figure(kind figureKind, src func() string, writing bool) ui.Element {
	shown := ui.NewSignal[*drawnFigure](nil)
	problem := ui.NewSignal("")
	// waiting は頼んで待っているもの。打つたびに頼むと溜まるので、1 つずつにする
	waiting := ""
	ui.WatchFunc(func() string { st.figs.version.Get(); return src() }, func(now, _ string) {
		if waiting != "" {
			if f := st.figs.get(kind, waiting); f == nil {
				return
			}
			waiting = ""
		}
		if now == "" {
			shown.Set(nil)
			problem.Set("")
			return
		}
		f := st.figs.get(kind, now)
		switch {
		case f == nil:
			waiting = now
		case f.problem != "":
			problem.Set(f.problem)
			if !writing {
				shown.Set(nil)
			}
		default:
			problem.Set("")
			shown.Set(f)
		}
	}, nil)
	scale := ui.Current().Scale()
	return ui.Column().Style(s.Width(s.Fill), s.Gap(6)).Children(func() {
		ui.Show(func() bool { return !writing && problem.Get() != "" }, func() {
			ui.Text(src).Style(s.Width(s.Fill), s.Font(st.look.Mono.Family), s.FontSize(st.look.Mono.Size), s.TextColor(st.look.Danger))
		})
		ui.DynamicOn(shown.Get, func(f *drawnFigure) {
			if f == nil {
				return
			}
			draw := func(p *ui.Painter, r ui.Rect) { f.paint(p, r, st.look.Ink) }
			if kind == figureDiagram {
				ui.Box().Style(s.Dynamic(func() s.Attr {
					w, h := f.size(kind, st.look.Text.Size, scale.Get())
					return s.Of(s.Width(w), s.MaxWidth(s.Percent(100)), s.AspectRatio(w/max(h, 1)))
				})).Draw(draw)
				return
			}
			// 幅に収まらない数式は横に送る。字の端が枠で切れないように、上下を少し空ける
			ui.Row().Style(s.Width(s.Fill), s.Padding(2, 0), s.Overflow(s.ScrollX), s.Justify(s.Center)).Children(func() {
				ui.Box().Style(s.NoShrink(true), s.Dynamic(func() s.Attr {
					w, h := f.size(kind, st.look.Text.Size, scale.Get())
					return s.Of(s.Width(w), s.Height(h))
				})).Draw(draw)
			})
		})
		ui.Show(func() bool { return problem.Get() != "" }, func() {
			ui.Text(func() string { return figureProblem(kind, problem.Get()) }).Style(s.Width(s.Fill), s.FontSize(st.look.Small), s.TextColor(st.look.Muted))
		})
	})
}

func figureProblem(kind figureKind, problem string) string {
	name := "数式"
	if kind == figureDiagram {
		name = "図"
	}
	return name + "を表示できません：" + problem
}

// heldMark はまだ描けていない文中の数式の、閉じる記号の前に入れる見えない文字。
const heldMark = "⁠"

func inlineTex(text string) string { return strings.TrimSpace(strings.TrimSuffix(text, heldMark)) }

// inlineMath は文中の数式を Markdown の部品に渡す。描けていないものと誤りのあるものは TeX のまま出す。
func (st *Set) inlineMath(tex string, size float32) (markdown.InlineObject, bool) {
	f := st.figs.get(figureInline, inlineTex(tex))
	if f == nil || f.problem != "" {
		return markdown.InlineObject{}, false
	}
	return markdown.InlineObject{Width: f.width * size, Height: f.height * size, Depth: max(f.depth*size, 0),
		Draw: func(p *ui.Painter, r ui.Rect) { f.paint(p, r, st.look.Ink) }}, true
}

// 数式の記号にしないものの置き換え。長さを変えないものは、位置を本文と合わせたまま読み直すのに使う。
var (
	maskSame   = map[string]string{"$$": ";;", `\[`: ";;", `\(`: ";;"}
	maskEntity = map[string]string{"$$": "&#36;&#36;", `\[`: "&#91;", `\(`: "&#40;"}
)

// notMath は doc が数式と読んだもののうち、数式にしないものの始まり。\[ と \( は記号を打ち消す \ で、閉じていない $$ はただの文字。
func notMath(doc *parser.Document) []int {
	src := doc.Source()
	if !strings.Contains(src, "$$") && !strings.Contains(src, `\[`) && !strings.Contains(src, `\(`) {
		return nil
	}
	var out []int
	for i := 1; i < doc.Len(); i++ {
		if b := doc.Block(i); b.Kind == parser.MathBlock {
			text := strings.TrimRight(src[b.Start:b.End], " \t\r\n")
			if len(text) < 4 || !strings.HasPrefix(text, "$$") || !strings.HasSuffix(text, "$$") {
				out = append(out, b.Start)
			}
			continue
		}
		for _, n := range doc.Inlines(i) {
			if n.Kind == parser.Math && src[n.Start] == '\\' {
				out = append(out, n.Start)
			}
		}
	}
	return out
}

// shown は読むだけの表示に渡す本文。数式にしない記号を置き換え、まだ描けていない文中の数式には印を付ける。
func (st *Set) shown(src string) string {
	for {
		if !strings.Contains(src, "$") && !strings.Contains(src, `\[`) && !strings.Contains(src, `\(`) {
			return src
		}
		doc := parser.New(parser.Default | Syntax)
		doc.Set(src)
		at := notMath(doc)
		if len(at) == 0 {
			return st.holdMath(doc)
		}
		for i := len(at) - 1; i >= 0; i-- {
			src = src[:at[i]] + maskEntity[src[at[i]:at[i]+2]] + src[at[i]+2:]
		}
	}
}

// holdMath はまだ描けていない文中の数式に heldMark を入れる。Markdown の部品は本文が変わらないと数式を聞き直さないので、描けたときに本文が変わるようにしておく。
func (st *Set) holdMath(doc *parser.Document) string {
	src := doc.Source()
	var out strings.Builder
	at := 0
	for i := 1; i < doc.Len(); i++ {
		for _, n := range doc.Inlines(i) {
			if n.Kind == parser.Math && st.figs.get(figureInline, inlineTex(n.Text)) == nil {
				end := n.End - 1
				if n.Display {
					end--
				}
				out.WriteString(src[at:end] + heldMark)
				at = end
			}
		}
	}
	if at == 0 {
		return src
	}
	st.figs.version.Get()
	return out.String() + src[at:]
}
