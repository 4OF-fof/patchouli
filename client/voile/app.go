package main

import (
	"encoding/json"
	"errors"
	"iter"
	"maps"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
	"github.com/4OF-fof/patchouli/sdk/go/note"
	"github.com/4OF-fof/patchouli/sdk/md"
)

type Phase int

const (
	PhaseConnecting Phase = iota
	PhaseStarting
	PhaseWaiting
	PhaseStopped
	PhaseMissing
	PhaseDenied
	PhaseFailed
	PhaseReady
)

type Kind int

const (
	KindImage Kind = iota
	KindVideo
	KindAudio
	KindNote
	KindOther
	// KindFolder は削除済みの一覧に出す、中身ごと削除したフォルダ
	KindFolder
)

// mediaFolder は KindFolder の項目の Media。コアからは届かない
const mediaFolder = "folder"

var (
	imageExts = []string{"png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "svg", "tif", "tiff", "heic", "psd"}
	videoExts = []string{"mp4", "webm", "mov", "m4v", "mkv", "avi"}
	audioExts = []string{"mp3", "wav", "ogg", "flac", "m4a", "aac", "opus"}
	// bitmapCache が自分で読める形式。サムネイルがまだないとき、元のファイルをそのまま読む
	decodable = []string{"png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"}
)

type Item struct {
	ID   string
	Lib  string
	Data *ui.Signal[core.Item]
	// Trashed は削除済みの一覧から作った項目。TrashAt は削除した日時、TrashParent は入っていたフォルダ
	Trashed     bool
	TrashAt     string
	TrashParent string
	// Entry はアーカイブの中のファイルの項目だけが持つ
	Entry *entry
}

func newItem(lib string, d core.Item) *Item {
	return &Item{ID: d.ID, Lib: lib, Data: ui.NewSignalFunc(d, nil)}
}

func kindOf(d core.Item) Kind {
	if d.Note {
		return KindNote
	}
	switch d.Media {
	case "image":
		return KindImage
	case "video":
		return KindVideo
	case "audio":
		return KindAudio
	case mediaFolder:
		return KindFolder
	}
	ext := strings.ToLower(d.Ext)
	switch {
	case slices.Contains(imageExts, ext):
		return KindImage
	case slices.Contains(videoExts, ext):
		return KindVideo
	case slices.Contains(audioExts, ext):
		return KindAudio
	}
	return KindOther
}

func titleOf(d core.Item) string {
	// フォルダの素材の Ext は「プラグイン/種類」で、ファイルの拡張子ではない
	if d.Note || d.Ext == "" || strings.Contains(d.Ext, "/") {
		return d.Name
	}
	return d.Name + "." + d.Ext
}

// aspect は幅÷高さ。大きさがわからなければ種類から決める。
func aspectOf(d core.Item) float32 {
	if d.Width > 0 && d.Height > 0 {
		return min(max(float32(d.Width)/float32(d.Height), 0.4), 3)
	}
	switch kindOf(d) {
	case KindVideo:
		return 16.0 / 9
	case KindNote:
		return 0.78
	case KindAudio:
		return 1
	}
	return 1
}

type TagCount struct {
	Tag   string `json:"tag"`
	Count int    `json:"count"`
}

type Lib struct {
	ID       string
	Info     *ui.Signal[core.Library]
	Loaded   *ui.Signal[bool]
	Count    *ui.Signal[int]
	Unsorted *ui.Signal[int]
	Trash    *ui.Signal[int]
	Folders  *ui.Signal[[]Folder]
	Tags     *ui.Signal[[]TagCount]
	// Orphans は本体のファイルが見つからない情報
	Orphans *ui.Signal[[]core.Orphan]
	// Changed は項目が変わるたびに増える。一覧を問い合わせ直す合図
	Changed *ui.Signal[int]
	// Shapes は項目の縦横比が変わるたびに増える。格子を並べ直す合図。格子が項目ごとの Data を購読しないで済むようにする
	Shapes *ui.Signal[int]
	// Facts は項目の中身が変わるたびに増える。複数を選んだときの右の列が、項目ごとの Data を購読せずにまとめ直す合図
	Facts *ui.Signal[int]
	// Known は known が変わるたびに増える
	Known *ui.Signal[int]
	// Smarts はスマートフォルダ。SmartN は ID ごとの件数
	Smarts *ui.Signal[[]Smart]
	SmartN *ui.Signal[map[string]int]

	items map[string]*Item
	known map[string]known
	// tagN はタグごとの、そのタグかサブタグが付いた項目の数。項目が変わるたびに足し引きする
	tagN    map[string]int
	folders []core.Folder
	loading bool
	// stale は読み込んでいるあいだに、読み直しの知らせが届いたか
	stale   bool
	refresh func()
	// smartsReady は保存したスマートフォルダを読み終えたか。sealing は暗号化を頼んだ回数、counting は件数を数え始めた回数
	smartsReady bool
	sealing     int
	counting    atomic.Int64
}

// Folder はコアのフォルダに、外側から並べた名前の道筋と、子のフォルダの分を含む項目の数を足したもの。
type Folder struct {
	core.Folder
	Path  []string
	Count int
}

func byFolderID(list []Folder) map[string]Folder {
	out := make(map[string]Folder, len(list))
	for _, f := range list {
		out[f.ID] = f
	}
	return out
}

// byFolder は items を、入っているフォルダとその外側のフォルダの ID と組にして 1 つずつ出す。フォルダのない項目は "" と組にする。
func (l *Lib) byFolder(items iter.Seq[*Item]) iter.Seq2[string, *Item] {
	parents := make(map[string]string, len(l.folders))
	for _, f := range l.folders {
		parents[f.ID] = f.Parent
	}
	return func(yield func(string, *Item) bool) {
		for it := range items {
			f := it.Data.Peek().Folder
			if !yield(f, it) {
				return
			}
			for f = parents[f]; f != ""; f = parents[f] {
				if !yield(f, it) {
					return
				}
			}
		}
	}
}

func (l *Lib) folderCounts(items iter.Seq[*Item]) map[string]int {
	counts := map[string]int{}
	for f := range l.byFolder(items) {
		counts[f]++
	}
	return counts
}

// setFolders はコアから受けたフォルダと今の項目から、道筋と数を出し直す。
func (l *Lib) setFolders() {
	counts := l.folderCounts(maps.Values(l.items))
	paths := core.Paths(l.folders)
	out := make([]Folder, len(l.folders))
	for i, f := range l.folders {
		out[i] = Folder{Folder: f, Path: paths[f.ID], Count: counts[f.ID]}
	}
	l.Folders.Set(out)
}

// setData は項目の中身を差し替える。縦横比が変わったら Shapes を進める。
func (l *Lib) setData(it *Item, d core.Item) {
	old := it.Data.Peek()
	if aspectOf(old) != aspectOf(d) {
		l.Shapes.Set(l.Shapes.Peek() + 1)
	}
	if l.items[it.ID] == it && !slices.Equal(old.Tags, d.Tags) {
		l.addTags(old.Tags, -1)
		l.addTags(d.Tags, 1)
	}
	it.Data.Set(d)
	l.Facts.Set(l.Facts.Peek() + 1)
}

// addTags は tags の付いた項目 1 つ分を、タグごとの数に n だけ足す。親のタグには 1 つの項目を 1 回だけ足す。
func (l *Lib) addTags(tags []string, n int) {
	for _, p := range tagPaths(tags) {
		if l.tagN[p] += n; l.tagN[p] <= 0 {
			delete(l.tagN, p)
		}
	}
}

// tagPaths は tags とその親のタグを、重ねずに並べる。
func tagPaths(tags []string) []string {
	var out []string
	for _, t := range tags {
		for p := t; p != "" && !slices.Contains(out, p); p, _ = splitTag(p) {
			out = append(out, p)
		}
	}
	return out
}

// splitTag はタグを親のタグと最後の名前に分ける。親がなければ up は空。
func splitTag(t string) (up, leaf string) {
	i := strings.LastIndexByte(t, '/')
	if i < 0 {
		return "", t
	}
	return t[:i], t[i+1:]
}

// unload は中身を手放す。戻ってきたときに読み直す。
func (l *Lib) unload() {
	if l.refresh != nil {
		l.refresh()
		l.refresh = nil
	}
	l.items = map[string]*Item{}
	l.known = map[string]known{}
	l.tagN = map[string]int{}
	l.folders = nil
	l.Folders.Set(nil)
	l.Tags.Set(nil)
	l.Orphans.Set(nil)
	l.Count.Set(0)
	l.Unsorted.Set(0)
	l.Trash.Set(0)
	l.dropSmarts()
	l.Loaded.Set(false)
}

type PlaceKind string

const (
	PlaceAll      PlaceKind = "all"
	PlaceUnsorted PlaceKind = "unsorted"
	PlaceRecent   PlaceKind = "recent"
	PlaceTrash    PlaceKind = "trash"
	PlaceFolder   PlaceKind = "folder"
	PlaceTag      PlaceKind = "tag"
	PlaceTags     PlaceKind = "tags"
	PlaceOrphans  PlaceKind = "orphans"
	PlaceSmart    PlaceKind = "smart"
	// PlaceClassify は ID のフォルダのすぐ中の項目を、サブフォルダへ振り分けるページ
	PlaceClassify PlaceKind = "classify"
)

// isIndex はタグやファイルのない情報を並べるページ。検索の語があるときはライブラリ全体の検索結果を出す。
func (k PlaceKind) isIndex() bool {
	return k == PlaceTags || k == PlaceOrphans
}

type Where struct {
	Lib  string
	Kind PlaceKind
	ID   string
}

type App struct {
	ctx *ui.Context

	mu   sync.Mutex
	conn *core.Conn

	state State

	phase   *ui.Signal[Phase]
	problem *ui.Signal[string]
	version *ui.Signal[string]
	content string
	paths   bool

	libs    *ui.Signal[[]*Lib]
	libByID map[string]*Lib
	// archiveExts はコアがアーカイブとして開ける拡張子。プラグインは全ライブラリで共通なので、ライブラリごとには持たない
	archiveExts []string

	where *ui.Signal[Where]
	query *ui.Signal[string]
	order *ui.Signal[[]*Item]
	// orderOf は order が何をどう並べたものか。ページとカードの飛ぶ鍵に入れ、ほかの場所や条件の一覧にある同じ項目から飛ばないようにする
	orderOf *ui.Signal[gridOf]
	// listed は order を求めたときの条件。問い合わせに失敗したときと、一覧のないページでは空
	listed listKey
	// total はフィルタをかける前の件数
	total *ui.Signal[int]
	// filter は場所を移ってもかけたままにし、ライブラリを切り替えると外す。保存はしない。スマートフォルダを見ているあいだは働かない
	filter     *ui.Signal[*Filter]
	filterOpen *ui.Signal[bool]
	// draft は見ているスマートフォルダの、変えて保存していない条件。変えていなければ nil
	draft *ui.Signal[*Cond]
	// near は今の検索の語で行った AI 検索。行っていなければ nil。side は一覧に出している結果で、words は名前・タグ・メモの結果の件数
	near  *ui.Signal[*nearby]
	side  *ui.Signal[int]
	words *ui.Signal[int]
	// nearSlow は AI の答えが遅れているか
	nearSlow *ui.Signal[bool]
	nearRest func()
	// choosing は開いている条件の候補の数
	choosing int
	// classify は分類のページの振り分け。AI の答えを待っているあいだと、ほかのページでは nil
	classify *ui.Signal[*classifyDraft]
	// classifyCount は分類のページの、移動先ごとの項目の数
	classifyCount *ui.Memo[map[string]int]
	// destOpen は分類のページの、移動先のメニューを開く合図
	destOpen *ui.Signal[bool]

	listing  *ui.Signal[bool]
	selected *ui.Signal[string]
	picks    *ui.Signal[picks]
	anchor   string
	// gap は選んでいた項目が一覧から消えた位置。選んでいないときの矢印はここから動かす。なければ -1
	gap    int
	viewer *ui.Signal[string]
	// viewList はビューアで送る並び。開いたときの一覧の並びを保ち、あとから一覧に入った項目だけを差し込む
	viewList *ui.Signal[[]*Item]
	// viewOf は viewList を写した一覧。一覧の場所や条件が変わったら写し直す
	viewOf gridOf
	// returning はビューアを閉じて一覧へ戻っている項目。カードを作り直しても枠の外へ浮いて飛ばす
	returning string
	// main は一覧に重ねるビューアの状態
	main *viewerState
	// windows は開いている別ウィンドウのビューア
	windows []*viewerWindow
	// archives は中を出しているアーカイブ。サムネイルの知らせを渡す
	archives []*archive
	// notes は編集しているノート。閉じたあとも、残りを送り終えるまで持つ
	notes []*noteDoc
	// writing は作ったばかりで、開いたらすぐ書き始めるノートの ID
	writing string
	// passwords は合っていたアーカイブのパスワード。Voile を閉じるかライブラリがロックされるまで覚え、保存しない
	passwords map[passwordKey]string
	cardsFly  *ui.Memo[bool]

	detail      *ui.Signal[bool]
	sidebarOpen *ui.Signal[bool]
	// folds は節の開閉。畳んだものは state.Folded に覚える
	folds map[string]*ui.Signal[bool]
	// pins は見ているライブラリのサイドバーのピン留め。ライブラリごとの分は state.Pins に持つ
	pins      *ui.Signal[[]Pin]
	rowHeight *ui.Signal[float64]
	sort      *ui.Signal[string]
	// flat はフォルダを展開し、中のフォルダや項目もまとめて並べるか
	flat         *ui.Signal[bool]
	appearance   *ui.Signal[Appearance]
	settingsOpen *ui.Signal[bool]
	// thumbAsJacket は音声に設定したサムネイルをジャケットにも適用するか
	thumbAsJacket *ui.Signal[bool]
	browsers      *ui.Signal[map[string]Browser]
	playback      *ui.Signal[Playback]
	playbackSave  func()
	// waved は最後に波形を作り終えた項目
	waved *ui.Signal[*waved]
	// link は開くのを待っているリンク。待っていなければ空
	link itemLink

	thumbs *bitmapCache
	// md はノートの数式と図と、エディタの見た目
	md *md.Set
	// pages はノートに埋め込んだ URL のページ。pagesAsked は調べているもの。変わると pagesAt を増やす
	pages      map[string]*pageInfo
	pagesAsked map[string]bool
	pagesAt    *ui.Signal[int]
	scrollTo   func(id string)
	scrollBy   func(dy float32) bool
	gridEl     ui.Element
	// gridKeys は gridEl の一覧のキーを受ける
	gridKeys func(ui.KeyEvent) bool
	viewerEl ui.Element
	searchEl *ui.TextInputElement
	cellEls  map[string]ui.Element
	// folderEls は一覧に出ているフォルダのカード
	folderEls map[string]ui.Element
	// dropInto はファイルをカードの間の隙間に重ねているときの、落とすと入るフォルダ
	dropInto *ui.Signal[string]

	undos []undoStep
	dlg   *dialogs
	// opened は階層の一覧で開いている行。鍵は一覧ごと・ライブラリごとに分ける
	opened  map[string]picks
	busy    *ui.Signal[string]
	tagOpen *ui.Signal[bool]
	// tagAt はタグのポップオーバーを付ける場所
	tagAt    *ui.Signal[ui.Rect]
	tagItems []*Item
	// recents はライブラリの ID ごとの最近使用したタグ
	recents  *ui.Signal[map[string][]string]
	barTagEl ui.Element
	// menuAt は一覧の上のポインターの位置。右クリックはメニューが先に受け取り位置が届かないので、動くたびに覚えておき、メニューから開くものをここに出す
	menuAt   ui.Point
	dragging []*Item
	tray     *tray
}

func newApp() *App {
	st := loadState()
	a := &App{
		state:         st,
		phase:         ui.NewSignal(PhaseConnecting),
		problem:       ui.NewSignal(""),
		version:       ui.NewSignal(""),
		libs:          ui.NewSignalFunc[[]*Lib](nil, slices.Equal),
		libByID:       map[string]*Lib{},
		where:         ui.NewSignal(Where{}),
		query:         ui.NewSignal(""),
		order:         ui.NewSignalFunc[[]*Item](nil, slices.Equal),
		orderOf:       ui.NewSignal(gridOf{}),
		total:         ui.NewSignal(0),
		filter:        ui.NewSignal[*Filter](nil),
		filterOpen:    ui.NewSignal(false),
		draft:         ui.NewSignal[*Cond](nil),
		near:          ui.NewSignal[*nearby](nil),
		side:          ui.NewSignal(sideWords),
		words:         ui.NewSignal(0),
		nearSlow:      ui.NewSignal(false),
		nearRest:      func() {},
		classify:      ui.NewSignal[*classifyDraft](nil),
		listing:       ui.NewSignal(false),
		selected:      ui.NewSignal(""),
		picks:         newPicks(),
		gap:           -1,
		viewer:        ui.NewSignal(""),
		viewList:      ui.NewSignalFunc[[]*Item](nil, slices.Equal),
		main:          newViewerState(stagePad{top: 8, x: 64, bottom: 24}),
		detail:        ui.NewSignal(st.Detail),
		sidebarOpen:   ui.NewSignal(st.Sidebar),
		folds:         map[string]*ui.Signal[bool]{},
		pins:          ui.NewSignalFunc[[]Pin](nil, slices.Equal),
		rowHeight:     ui.NewSignal(st.RowHeight),
		sort:          ui.NewSignal(st.Sort),
		flat:          ui.NewSignal(st.Flat),
		appearance:    ui.NewSignal(st.Appearance),
		settingsOpen:  ui.NewSignal(false),
		thumbAsJacket: ui.NewSignal(st.ThumbAsJacket),
		browsers:      ui.NewSignalFunc[map[string]Browser](st.Browsers, maps.Equal),
		playback:      ui.NewSignal(st.Playback),
		playbackSave:  func() {},
		waved:         ui.NewSignal[*waved](nil),
		pages:         map[string]*pageInfo{},
		pagesAsked:    map[string]bool{},
		pagesAt:       ui.NewSignal(0),
		scrollTo:      func(string) {},
		scrollBy:      func(float32) bool { return false },
		cellEls:       map[string]ui.Element{},
		dropInto:      ui.NewSignal(""),
		passwords:     map[passwordKey]string{},
		dlg:           newDialogs(),
		opened:        map[string]picks{},
		busy:          ui.NewSignal(""),
		tagOpen:       ui.NewSignal(false),
		tagAt:         ui.NewSignal(ui.Rect{}),
		recents:       ui.NewSignalFunc(st.RecentTags, nil),
		tray:          newTray(),
	}
	a.thumbs = newBitmapCache(a.readSource)
	a.md = md.New(noteLook, a.post)
	return a
}

func (a *App) post(fn func()) { a.ctx.Post(fn) }

func (a *App) c() *core.Conn {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.conn
}

// call はコアを呼ぶ。主スレッドから呼ばない。
func (a *App) call(method string, params map[string]any, out any) error {
	c := a.c()
	if c == nil {
		return core.ErrLost
	}
	return c.Call(method, params, out)
}

func (a *App) persist() {
	a.state.Appearance = a.appearance.Peek()
	a.state.RowHeight = a.rowHeight.Peek()
	a.state.Sort = a.sort.Peek()
	a.state.Flat = a.flat.Peek()
	a.state.Detail = a.detail.Peek()
	a.state.Sidebar = a.sidebarOpen.Peek()
	a.state.ThumbAsJacket = a.thumbAsJacket.Peek()
	a.state.Browsers = a.browsers.Peek()
	if w := a.where.Peek(); w.Lib != "" {
		a.state.LastLibrary = w.Lib
	}
	a.state.Playback = a.playback.Peek()
	a.state.RecentTags = a.recents.Peek()
	st := a.state
	st.Pins = savable(a, a.state.Pins)
	st.SideOpen = savable(a, a.state.SideOpen)
	st.RecentTags = savable(a, a.state.RecentTags)
	st.Smarts = savable(a, a.state.Smarts)
	st.SealedSmarts = maps.Clone(a.state.SealedSmarts)
	go saveState(st)
}

// savable はライブラリの ID ごとの値から、秘匿ライブラリの分を外した写しを作る。
func savable[T any](a *App, all map[string][]T) map[string][]T {
	out := map[string][]T{}
	for id, v := range all {
		if l := a.lib(id); len(v) > 0 && (l == nil || !l.Info.Peek().Secret) {
			out[id] = v
		}
	}
	return out
}

func (a *App) lib(id string) *Lib { return a.libByID[id] }

func (a *App) item(id string) *Item {
	w := a.where.Peek()
	if l := a.lib(w.Lib); l != nil {
		if it := l.items[id]; it != nil {
			return it
		}
	}
	for _, it := range a.order.Peek() {
		if it.ID == id {
			return it
		}
	}
	return nil
}

func (a *App) connect() {
	a.post(func() {
		a.phase.Set(PhaseConnecting)
		a.problem.Set("")
	})
	c, err := core.Dial(a.onEvent, a.onClose)
	if errors.Is(err, core.ErrStopped) {
		a.post(func() { a.phase.Set(PhaseStarting) })
		if err = core.Start(15 * time.Second); err == nil {
			c, err = core.Dial(a.onEvent, a.onClose)
		}
	}
	if err != nil {
		a.post(func() {
			switch {
			case errors.Is(err, core.ErrMissing):
				a.phase.Set(PhaseMissing)
			case errors.Is(err, core.ErrStopped):
				a.phase.Set(PhaseStopped)
			default:
				a.phase.Set(PhaseFailed)
			}
			a.problem.Set(err.Error())
		})
		return
	}
	a.mu.Lock()
	a.conn = c
	a.mu.Unlock()
	waiting := time.AfterFunc(600*time.Millisecond, func() { a.post(func() { a.phase.Set(PhaseWaiting) }) })
	var hello core.Hello
	err = c.Call("hello", map[string]any{
		"client":   "app",
		"name":     "Voile",
		"protocol": core.Protocol,
		"permissions": []string{
			"item.read", "item.write", "item.delete",
			"note.read", "note.create", "note.write",
			"asset.read", "asset.create", "asset.write",
			"ai.search",
		},
		"libraries": "*",
		"paths":     true,
	}, &hello)
	waiting.Stop()
	if err != nil {
		c.Close()
		a.post(func() {
			if core.IsCode(err, core.CodeDenied) {
				a.phase.Set(PhaseDenied)
			} else {
				a.phase.Set(PhaseFailed)
			}
			a.problem.Set(err.Error())
		})
		return
	}
	_ = c.Call("subscribe", map[string]any{"events": append([]string{
		"library.changed", "libraries.changed", "trash.changed", "thumbnail", "work", "notice", "core.stopping",
	}, note.Events...)}, nil)
	a.post(func() {
		a.content = hello.Content
		a.paths = hello.Paths
		a.version.Set(hello.Version)
		a.phase.Set(PhaseReady)
		a.rejoinNotes()
		link := a.link
		a.setLibraries(hello.Libraries)
		if l := a.lib(a.where.Peek().Lib); l != nil {
			a.loadLib(l)
		} else if a.lib(link.lib) == nil {
			a.chooseDefault()
		}
		if link != (itemLink{}) {
			a.openLink(link)
		}
	})
}

// chooseDefault は前に見ていたライブラリを開く。なければロックされていない最初のもの、それもなければ最初のもの。
func (a *App) chooseDefault() {
	id := a.state.LastLibrary
	if a.lib(id) == nil {
		id = ""
		libs := a.libs.Peek()
		for _, l := range libs {
			if !l.Info.Peek().Locked {
				id = l.ID
				break
			}
		}
		if id == "" && len(libs) > 0 {
			id = libs[0].ID
		}
	}
	if id != "" {
		a.choose(Where{Lib: id, Kind: PlaceAll})
	}
}

func (a *App) setLibraries(list []core.Library) {
	var libs []*Lib
	seen := map[string]bool{}
	for _, info := range list {
		seen[info.ID] = true
		l := a.libByID[info.ID]
		if l == nil {
			l = &Lib{
				ID:       info.ID,
				Info:     ui.NewSignal(info),
				Loaded:   ui.NewSignal(false),
				Count:    ui.NewSignal(0),
				Unsorted: ui.NewSignal(0),
				Trash:    ui.NewSignal(0),
				Folders:  ui.NewSignalFunc[[]Folder](nil, nil),
				Tags:     ui.NewSignalFunc[[]TagCount](nil, slices.Equal),
				Orphans:  ui.NewSignalFunc[[]core.Orphan](nil, nil),
				Changed:  ui.NewSignal(0),
				Shapes:   ui.NewSignal(0),
				Facts:    ui.NewSignal(0),
				Known:    ui.NewSignal(0),
				Smarts:   ui.NewSignalFunc[[]Smart](nil, slices.Equal),
				SmartN:   ui.NewSignalFunc[map[string]int](nil, maps.Equal),
				items:    map[string]*Item{},
				known:    map[string]known{},
				tagN:     map[string]int{},
			}
			a.libByID[info.ID] = l
		} else {
			wasLocked := l.Info.Peek().Locked
			l.Info.Set(info)
			if info.Locked {
				maps.DeleteFunc(a.passwords, func(k passwordKey, _ string) bool { return k.lib == info.ID })
				l.dropSmarts()
				if l.ID == a.where.Peek().Lib {
					a.draft.Set(nil)
					a.dlg.smart.Set(nil)
				}
			}
			if wasLocked && !info.Locked && l.ID == a.where.Peek().Lib {
				a.loadLib(l)
			}
		}
		libs = append(libs, l)
	}
	for id := range a.libByID {
		if !seen[id] {
			delete(a.libByID, id)
		}
	}
	a.libs.Set(libs)
	if w := a.where.Peek(); w.Lib != "" && a.lib(w.Lib) == nil {
		a.where.Set(Where{})
		a.order.Set(nil)
		a.chooseDefault()
	}
}

func (a *App) onClose() {
	a.mu.Lock()
	a.conn = nil
	a.mu.Unlock()
	a.post(func() {
		if a.phase.Peek() == PhaseReady {
			a.phase.Set(PhaseStopped)
			a.problem.Set("コアが停止しました")
		}
		a.dropNotes()
		a.viewer.Set("")
	})
}

// choose は主スレッドから呼ぶ。見る所を変え、まだ読んでいないライブラリを読み込む。
// ライブラリを切り替えると、前のライブラリの中身は手放す。
func (a *App) choose(w Where) {
	l := a.lib(w.Lib)
	if l == nil {
		return
	}
	prev := a.where.Peek()
	if prev == w {
		return
	}
	a.enter(w)
	if prev.Lib != w.Lib {
		a.pickOne("")
		a.undos = nil
		a.link = itemLink{}
		a.viewer.Set("")
		a.clearFilter()
		if old := a.lib(prev.Lib); old != nil {
			old.unload()
		}
		lib := w.Lib
		go func() { _ = a.call("library.open", map[string]any{"library": lib}, nil) }()
		a.pins.Set(a.state.Pins[w.Lib])
	}
	a.query.Set("")
	a.draft.Set(nil)
	a.where.Set(w)
	if !l.Loaded.Peek() {
		a.loadLib(l)
	}
	a.persist()
}

// loadLib は主スレッドから呼ぶ。項目・フォルダ・タグをまとめて受け取る。
func (a *App) loadLib(l *Lib) {
	if l.loading || l.Info.Peek().Locked {
		return
	}
	l.loading = true
	id := l.ID
	smarts, sealed := a.state.Smarts[id], ""
	if l.Info.Peek().Secret {
		smarts, sealed = nil, a.state.SealedSmarts[id]
	}
	unseal := sealed != "" && !l.smartsReady
	go func() {
		var snap core.Snapshot
		err := a.call("items.snapshot", map[string]any{"library": id}, &snap)
		var smartsErr error
		if err == nil && unseal {
			smarts, smartsErr = a.unsealSmarts(id, sealed)
		}
		a.post(func() {
			stale := l.stale
			l.loading, l.stale = false, false
			if a.where.Peek().Lib != id {
				return
			}
			if stale {
				a.loadLib(l)
				return
			}
			if err != nil {
				if !errors.Is(err, core.ErrLost) {
					a.ctx.Toast("ライブラリの読み込みに失敗しました：" + err.Error())
				}
				return
			}
			a.setFormats(snap.Formats)
			old := l.items
			l.items = make(map[string]*Item, len(snap.Items))
			for _, d := range snap.Items {
				if it := old[d.ID]; it != nil {
					l.setData(it, d)
					l.items[d.ID] = it
				} else {
					l.items[d.ID] = newItem(id, d)
				}
			}
			l.tagN = map[string]int{}
			for _, it := range l.items {
				l.addTags(it.Data.Peek().Tags, 1)
			}
			was := l.folders
			l.folders = snap.Folders
			l.setFolders()
			l.Orphans.Set(snap.Orphans)
			l.Count.Set(len(l.items))
			if !l.smartsReady && !l.Info.Peek().Locked {
				a.takeSmarts(l, smarts, smartsErr)
			}
			l.Loaded.Set(true)
			a.leaveGone(l, was)
			a.trayPrune(l)
			l.Changed.Set(l.Changed.Peek() + 1)
			go a.refreshTrash(id)
			go a.refreshSide(id)
			if a.link.lib == id {
				a.followLink()
			}
		})
	}()
}

func (a *App) setFormats(list []core.Format) {
	a.archiveExts = nil
	for _, f := range list {
		if f.Archive {
			a.archiveExts = append(a.archiveExts, f.Ext)
		}
	}
}

// refreshTrash は削除済みの数をコアに問い合わせ直す。
// コアは 1 つの接続の問い合わせを順に答え、大きいライブラリでは変更の直後の未整理の数に時間がかかるので、その後ろに並ばないように分けて先に送る
func (a *App) refreshTrash(lib string) {
	var trash []core.Trashed
	err := a.call("trash.list", map[string]any{"library": lib}, &trash)
	a.post(func() {
		if l := a.lib(lib); err == nil && l != nil && l.Loaded.Peek() {
			l.Trash.Set(len(trash))
		}
	})
}

// refreshSide はサイドバーの件数（未整理・タグ・スマートフォルダ）をコアに問い合わせ直す。
func (a *App) refreshSide(lib string) {
	var unsorted []string
	errU := a.call("items.match", a.withToday(map[string]any{"library": lib, "condition": conditionOf(Where{Kind: PlaceUnsorted}, nil)}), &unsorted)
	var tags []TagCount
	errG := a.call("tags.list", map[string]any{"library": lib}, &tags)
	a.post(func() {
		l := a.lib(lib)
		if l == nil || !l.Loaded.Peek() {
			return
		}
		if errU == nil {
			l.Unsorted.Set(len(unsorted))
		}
		if errG == nil {
			slices.SortStableFunc(tags, func(x, y TagCount) int { return y.Count - x.Count })
			l.Tags.Set(tags)
		}
		a.countSmarts(l)
	})
}

func (a *App) withToday(p map[string]any) map[string]any {
	now := time.Now()
	_, off := now.Zone()
	p["tzOffset"] = off / 60
	p["today"] = map[string]any{"weekday": int(now.Weekday()), "day": now.Day()}
	return p
}

// conditionOf は見る所 w とフィルタ f をコアの条件にする。
func conditionOf(w Where, f *Filter) map[string]any {
	rules := f.rules()
	if r, ok := placeRule(w); ok {
		rules = append(rules, r)
	}
	return conditionMap(opAll, rules)
}

// placeRule は見る所 w に出す項目の条件。ライブラリのすべてを出す所なら ok は false。
func placeRule(w Where) (r Rule, ok bool) {
	switch w.Kind {
	case PlaceUnsorted:
		return Rule{Field: fieldState, Op: opAny, Values: []string{stateUnsorted}}, true
	case PlaceRecent:
		return Rule{Field: fieldAge, Op: opAny, Values: []string{"week"}}, true
	case PlaceFolder:
		return Rule{Field: fieldFolder, Op: opAny, Values: []string{w.ID}}, true
	case PlaceTag:
		return Rule{Field: fieldTag, Op: opAny, Values: []string{w.ID}}, true
	}
	return Rule{}, false
}

func chipsOf(w Where) []map[string]any {
	switch w.Kind {
	case PlaceFolder:
		return []map[string]any{{"kind": "place", "place": map[string]any{"folder": w.ID}}}
	case PlaceTag:
		return []map[string]any{{"kind": "tag", "tag": w.ID}}
	}
	return []map[string]any{}
}

type listKey struct {
	where  Where
	query  string
	sort   string
	filter *Filter
	// cond は見ているスマートフォルダの条件。ほかの場所では nil
	cond *Cond
	// near は出している AI の結果。名前・タグ・メモの結果を出していれば nil
	near *nearby
	// nest はフォルダを格納して並べるか
	nest bool
	// classify は分類のページの振り分け。ほかの場所では nil
	classify *classifyDraft
	changed  int
}

// searched は query に当たる項目の ID を、当たりの強い順でコアに問い合わせる。
func (a *App) searched(lib, query string, chips []map[string]any) ([]string, error) {
	var hits []struct {
		ID string `json:"id"`
	}
	if err := a.call("items.search", a.withToday(map[string]any{"library": lib, "query": query, "chips": chips}), &hits); err != nil {
		return nil, err
	}
	ids := make([]string, len(hits))
	for i, h := range hits {
		ids[i] = h.ID
	}
	return ids, nil
}

// within は ids のうち set にもあるものを、ids の順に返す。
func within(ids, set []string) []string {
	in := make(map[string]bool, len(set))
	for _, id := range set {
		in[id] = true
	}
	var out []string
	for _, id := range ids {
		if in[id] {
			out = append(out, id)
		}
	}
	return out
}

// matchCond は条件 c に当てはまる項目の ID を sort の順に返す。
func (a *App) matchCond(lib string, c *Cond, sort string) (ids []string, err error) {
	err = a.call("items.match", a.withToday(map[string]any{"library": lib, "condition": c.core(), "sort": sort}), &ids)
	return
}

// matched は k に当てはまる項目の ID を一覧の順でコアに問い合わせる。total はフィルタをかける前の件数。
func (a *App) matched(k listKey) (ids []string, total int, err error) {
	if k.cond != nil {
		ids, err = a.matchCond(k.where.Lib, k.cond, k.sort)
		if q := strings.TrimSpace(k.query); q != "" && err == nil {
			var hits []string
			hits, err = a.searched(k.where.Lib, q, nil)
			ids = within(hits, ids)
		}
		return ids, len(ids), err
	}
	match := func(w Where, f *Filter) (out []string, err error) {
		p := a.withToday(map[string]any{"library": k.where.Lib, "condition": conditionOf(w, f), "sort": k.sort})
		if w.Kind == PlaceRecent {
			// コアの week は月曜からの今週なので、今日を日曜として渡し、今日を含む 7 日にする
			p["today"].(map[string]any)["weekday"] = int(time.Sunday)
		}
		err = a.call("items.match", p, &out)
		return
	}
	if strings.TrimSpace(k.query) == "" {
		if ids, err = match(k.where, k.filter); err != nil || k.filter == nil {
			return ids, len(ids), err
		}
		all, err := match(k.where, nil)
		return ids, len(all), err
	}
	hits, err := a.searched(k.where.Lib, k.query, chipsOf(k.where))
	if err != nil || k.filter == nil {
		return hits, len(hits), err
	}
	// items.search は条件を受けないので、条件に合う項目を別に聞いて重なりを取る
	fits, err := match(Where{}, k.filter)
	return within(hits, fits), len(hits), err
}

// relist は見る所・検索の語・並び順・フィルタから一覧の順をコアに問い合わせる。並べ方と当たりの判定はコアが決める。
func (a *App) relist(k listKey) {
	l := a.lib(k.where.Lib)
	if l == nil || !l.Loaded.Peek() && k.where.Kind != PlaceTrash || k.where.Kind.isIndex() && strings.TrimSpace(k.query) == "" ||
		k.where.Kind == PlaceSmart && k.cond == nil || k.where.Kind == PlaceClassify && k.classify == nil {
		a.listing.Set(false)
		a.orderOf.Set(gridOf{})
		a.listed = listKey{}
		a.order.Set(nil)
		a.prunePicks(nil)
		return
	}
	a.listing.Set(true)
	go func() {
		var ids []string
		var total int
		var trashed []core.Trashed
		var err error
		switch k.where.Kind {
		case PlaceTrash:
			err = a.call("trash.list", map[string]any{"library": k.where.Lib, "query": strings.TrimSpace(k.query)}, &trashed)
		case PlaceClassify:
			ids, total, err = a.matched(listKey{where: Where{Lib: k.where.Lib, Kind: PlaceFolder, ID: k.where.ID}, sort: k.sort})
		default:
			ids, total, err = a.matched(k)
		}
		a.post(func() {
			if a.listKey() != k {
				return
			}
			if err == nil {
				a.words.Set(len(ids))
			}
			if k.near != nil {
				if !k.near.done {
					return
				}
				ids, total, err = k.near.ids(), len(k.near.hits), nil
			}
			a.listing.Set(false)
			if err != nil {
				if !errors.Is(err, core.ErrLost) {
					a.ctx.Toast("一覧の取得に失敗しました：" + err.Error())
				}
				if a.orderOf.Peek().where != k.where {
					a.orderOf.Set(gridOf{where: k.where})
					a.listed = listKey{}
					a.total.Set(0)
					a.order.Set(nil)
					a.prunePicks(nil)
				}
				return
			}
			var out []*Item
			if k.where.Kind == PlaceTrash {
				for _, t := range trashed {
					d := core.Item{
						ID: t.ID, Name: t.Name, Ext: t.Ext, Note: t.Note, FilePath: t.FilePath,
						Thumb: t.Thumb, ThumbPath: t.ThumbPath, StandardThumb: t.StandardThumb, StandardThumbPath: t.StandardThumbPath,
						WaveThumb: t.WaveThumb, CustomThumb: t.CustomThumb, Fit: t.Fit, Media: t.Media, Width: t.Width, Height: t.Height,
					}
					if t.Folder {
						d.Media = mediaFolder
					}
					it := newItem(k.where.Lib, d)
					it.Trashed, it.TrashAt, it.TrashParent = true, t.At, t.Parent
					out = append(out, it)
				}
			} else {
				loose := k.nest || k.classify != nil
				out = make([]*Item, 0, len(ids))
				for _, id := range ids {
					if it := l.items[id]; it != nil && (!loose || it.Data.Peek().Folder == k.where.ID) {
						out = append(out, it)
					}
				}
			}
			of := gridOf{where: k.where, query: strings.TrimSpace(k.query), sort: k.sort, filter: k.filter, cond: k.cond, near: k.near, nest: k.nest}
			if d := k.classify; d != nil {
				of = gridOf{where: k.where, sort: k.sort}
				var grouped []*Item
				for _, g := range ui.Untrack(func() []classifyGroup { return d.groups(l, out) }) {
					grouped = append(grouped, g.items...)
				}
				out, total = grouped, len(grouped)
			}
			var prev []*Item
			if a.orderOf.Peek() == of {
				prev = a.order.Peek()
			}
			a.orderOf.Set(of)
			a.listed = k
			a.total.Set(total)
			a.order.Set(out)
			a.prunePicks(prev)
		})
	}()
}

// classifyNow は分類のページの振り分け。ほかの場所では nil。
func (a *App) classifyNow() *classifyDraft {
	if a.where.Get().Kind != PlaceClassify {
		return nil
	}
	return a.classify.Get()
}

func (a *App) listKey() listKey {
	w := a.where.Peek()
	ch := 0
	if l := a.lib(w.Lib); l != nil {
		ch = l.Changed.Peek()
	}
	return listKey{where: w, query: a.query.Peek(), sort: a.sort.Peek(), filter: a.filter.Peek(), cond: ui.Untrack(a.condNow), near: ui.Untrack(a.nearNow), nest: ui.Untrack(a.nested), classify: ui.Untrack(a.classifyNow), changed: ch}
}

func (a *App) onEvent(e core.Event) {
	switch e.Event {
	case "library.changed":
		var ch core.Changed
		if json.Unmarshal(e.Data, &ch) != nil {
			return
		}
		a.post(func() { a.applyChanged(e.Library, ch) })
	case "thumbnail":
		var t core.Thumbnail
		switch {
		case json.Unmarshal(e.Data, &t) != nil:
		case t.Archive != nil:
			a.post(func() {
				for _, ar := range a.archives {
					ar.thumbnail(e.Library, *t.Archive)
				}
			})
		case t.ID != "":
			a.post(func() { a.applyThumbnail(e.Library, t) })
		}
	case "work":
		var w core.WorkEvent
		if json.Unmarshal(e.Data, &w) == nil && len(w.Waveforms.Removed) > 0 {
			a.post(func() { a.waved.Set(&waved{e.Library, w.Waveforms.Removed}) })
		}
	case "trash.changed":
		lib := e.Library
		a.post(func() {
			w := a.where.Peek()
			if w.Lib != lib {
				return
			}
			go a.refreshTrash(lib)
			if w.Kind == PlaceTrash {
				a.relist(a.listKey())
			}
		})
	case "notice":
		var n core.Notice
		if json.Unmarshal(e.Data, &n) == nil && n.Text != "" {
			a.post(func() { a.ctx.Toast(n.Text) })
		}
	case "libraries.changed":
		go a.refreshLibraries()
	case note.Events[0], note.Events[1]:
		a.post(func() {
			for _, d := range a.notes {
				if d.note.Receive(e) {
					return
				}
			}
		})
	case "core.stopping":
		a.post(func() {
			a.phase.Set(PhaseStopped)
			a.problem.Set("コアが停止しました")
		})
	}
}

func (a *App) applyChanged(lib string, ch core.Changed) {
	l := a.lib(lib)
	if l == nil {
		return
	}
	if ch.Reset && l.loading {
		l.stale = true
		return
	}
	if !l.Loaded.Peek() {
		return
	}
	if ch.Reset {
		a.loadLib(l)
		return
	}
	if ch.Suggestions != nil {
		for _, id := range ch.Suggestions.Items {
			if id == a.viewer.Peek() || id == a.selected.Peek() {
				suggestionsChanged.Set(suggestionsChanged.Peek() + 1)
			}
		}
	}
	if ch.Details != nil {
		if k, ok := l.known[ch.Details.ID]; ok {
			k.Rows = ch.Details.Rows
			l.known[ch.Details.ID] = k
			l.knownChanged()
		}
	}
	if ch.Orphans != nil {
		l.Orphans.Set(ch.Orphans)
	}
	if len(ch.Items) == 0 && len(ch.Removed) == 0 && ch.Folders == nil {
		return
	}
	for _, d := range ch.Items {
		if it := l.items[d.ID]; it != nil {
			l.setData(it, d)
		} else {
			l.items[d.ID] = newItem(lib, d)
			l.addTags(d.Tags, 1)
		}
	}
	for _, id := range ch.Removed {
		if it := l.items[id]; it != nil {
			l.addTags(it.Data.Peek().Tags, -1)
			delete(l.items, id)
		}
	}
	// 一覧の順を問い合わせ直すまで待たずに、消えた項目をすぐ外す
	if len(ch.Removed) > 0 && a.where.Peek().Lib == lib {
		gone := func(it *Item) bool { return !it.Trashed && l.items[it.ID] == nil }
		if o := a.order.Peek(); slices.ContainsFunc(o, gone) {
			a.order.Set(slices.DeleteFunc(slices.Clone(o), gone))
			a.prunePicks(o)
		}
	}
	was := l.folders
	if ch.Folders != nil {
		l.folders = ch.Folders
	}
	l.setFolders()
	a.leaveGone(l, was)
	a.trayPrune(l)
	l.Count.Set(len(l.items))
	if l.refresh != nil {
		l.refresh()
	}
	l.refresh = a.ctx.After(200*time.Millisecond, func() {
		l.refresh = nil
		l.Changed.Set(l.Changed.Peek() + 1)
		go a.refreshSide(lib)
	})
}

func (a *App) applyThumbnail(lib string, t core.Thumbnail) {
	l := a.lib(lib)
	if l == nil {
		return
	}
	it := l.items[t.ID]
	if it == nil {
		return
	}
	d := it.Data.Peek()
	switch {
	case t.Failed:
		thumbFailed[it.Lib+"/"+it.ID] = true
		d.Thumb = ""
	case t.Thumb != "":
		d.Thumb = t.Thumb
		d.ThumbPath = ""
		d.CustomThumb = t.Custom
		if t.StandardThumb != "" {
			d.StandardThumb = t.StandardThumb
			d.StandardThumbPath = ""
		}
	}
	if t.Width > 0 && t.Height > 0 {
		d.Width, d.Height = t.Width, t.Height
	}
	if t.Fit != "" {
		d.Fit = t.Fit
	}
	if t.Media != "" {
		d.Media = t.Media
	}
	l.setData(it, d)
}

var (
	thumbFailed        = map[string]bool{}
	suggestionsChanged = ui.NewSignal(0)
)

func (a *App) refreshLibraries() {
	var list []core.Library
	if a.call("libraries.list", map[string]any{}, &list) == nil {
		a.post(func() { a.setLibraries(list) })
	}
}

// requestWork は見えている素材のサムネイルを先に作るよう頼む。
func (a *App) requestWork(lib string, ids []string, priority string) {
	go func() {
		_ = a.call("work.request", map[string]any{"library": lib, "ids": ids, "priority": priority}, nil)
	}()
}

func (a *App) showCoreWindow(section string) {
	go func() {
		c := a.c()
		if c == nil {
			rw, err := core.Dial(func(core.Event) {}, func() {})
			if err != nil {
				return
			}
			defer rw.Close()
			c = rw
		}
		p := map[string]any{}
		if section != "" {
			p["section"] = section
		}
		_ = c.Call("window.show", p, nil)
	}()
}

func (a *App) restart() {
	a.mu.Lock()
	if a.conn != nil {
		a.conn.Close()
		a.conn = nil
	}
	a.mu.Unlock()
	go a.connect()
}
