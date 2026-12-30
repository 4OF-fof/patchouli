package main

import (
	"cmp"
	"maps"
	"math/rand/v2"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

type passwordKey struct{ lib, id string }

// entry はアーカイブの中のファイルとしての項目の情報。
type entry struct {
	box        *arcBox
	path       string
	size       int64
	encrypted  bool
	executable bool
	// taken はコアが取り出し済みで、ファイルを読めるか。変えたら Data を置き直して知らせる
	taken bool
}

// readable は項目のファイルを読めるか。アーカイブの中のファイルは、コアが取り出すまで読めない。
func (it *Item) readable() bool { return it.Entry == nil || it.Entry.taken }

// noteMax は中の .md をノートとして表示する大きさの上限。
const noteMax = 8 << 20

func (a *App) isArchive(it *Item) bool {
	d := it.Data.Peek()
	return !d.Note && !it.Trashed && containsFold(a.archiveExts, d.Ext)
}

type arcPhase int

const (
	arcLoading arcPhase = iota
	arcLocked
	arcFailed
	arcReady
)

type arcState struct {
	phase   arcPhase
	problem string
}

// arcBox は開いているアーカイブ。id はコアに渡す ID で、中のアーカイブでは「外側の ID!パス」になる。
type arcBox struct {
	ar       *archive
	id, name string
	// up は中のアーカイブを開いた場所。いちばん外側のアーカイブでは空
	up       arcAt
	root     *arcDir
	files    map[string]*Item
	state    *ui.Signal[arcState]
	password *ui.Signal[string]
}

// arcDir はアーカイブの中のフォルダ。count と size は下のフォルダの分を含む。
type arcDir struct {
	path, name string
	parent     *arcDir
	dirs       []*arcDir
	files      []*Item
	// nested は中のアーカイブ。フォルダと同じカードで並べる
	nested []*Item
	count  int
	size   int64
	// faces は表紙にするファイル。media はそのうち画像・動画・音声のもの
	faces, media []*Item
}

// arcAt は見ている場所。open は開いているファイルで、格子を見ていれば nil。dir は目次を読むまで nil。
type arcAt struct {
	box  *arcBox
	dir  *arcDir
	open *Item
}

// arcAsk はパスワードの入力。try で確かめ、合っていたら then を呼ぶ。
type arcAsk struct {
	name string
	try  func(password string, done func(error))
	then func()
}

// archive はビューアに出しているアーカイブの中身。
type archive struct {
	a *App
	// vs はアーカイブを出しているビューア、inner は中のファイルを出すときの状態
	vs, inner *viewerState
	lib       string
	boxes     map[string]*arcBox
	at        *ui.Signal[arcAt]
	// shapes は中のファイルの縦横比が変わるたびに増える。格子を並べ直す合図
	shapes *ui.Signal[int]
	ask    *ui.Signal[*arcAsk]
	// note は待っていることか、開いているファイルを取り出せなかった理由
	note *ui.Signal[string]
	calm func()
	// jobs は答えを待っているコアの処理。taking は取り出しか目次の読み込み、thumbing はサムネイル
	jobs             map[uint32]bool
	taking, thumbing uint32
	news             []core.ArchiveThumb

	cells    map[string]ui.Element
	scrollTo func(id string)
	// returning はファイルを閉じて格子へ戻っている項目、from は上の階層へ戻る前にいた場所のカード
	returning, from string
}

// lastJob はコアに渡す番号。番号はほかのアプリと共通なので、重ならないよう起動ごとに違う所から数える。
var lastJob atomic.Uint32

func init() { lastJob.Store(rand.Uint32()) }

func (a *App) newArchive(it *Item, vs *viewerState) *archive {
	pad := vs.pad
	pad.top = 8
	ar := &archive{
		a: a, vs: vs, inner: newViewerState(pad), lib: it.Lib,
		boxes:    map[string]*arcBox{},
		shapes:   ui.NewSignal(0),
		ask:      ui.NewSignal[*arcAsk](nil),
		note:     ui.NewSignal(""),
		calm:     func() {},
		jobs:     map[uint32]bool{},
		cells:    map[string]ui.Element{},
		scrollTo: func(string) {},
	}
	ar.inner.viewHost = vs.viewHost
	ar.inner.open = func(id string) { vs.open(id) }
	b := ar.box(it.ID, titleOf(it.Data.Peek()), arcAt{})
	ar.at = ui.NewSignal(arcAt{box: b})
	return ar
}

func (ar *archive) box(id, name string, up arcAt) *arcBox {
	b := &arcBox{
		ar: ar, id: id, name: name, up: up,
		state:    ui.NewSignal(arcState{}),
		password: ui.NewSignal(ar.a.passwords[passwordKey{ar.lib, id}]),
	}
	ar.boxes[id] = b
	return b
}

// run は止められる処理をコアに頼み、済んだら主スレッドで then を呼ぶ。stop で止めたら呼ばない。
func (ar *archive) run(method string, b *arcBox, password string, more map[string]any, out any, then func(error)) uint32 {
	job := lastJob.Add(1)
	p := map[string]any{"library": ar.lib, "id": b.id, "job": job}
	if password != "" {
		p["password"] = password
	}
	maps.Copy(p, more)
	ar.jobs[job] = true
	go func() {
		err := ar.a.call(method, p, out)
		ar.a.post(func() {
			if ar.jobs[job] {
				delete(ar.jobs, job)
				then(err)
			}
		})
	}()
	return job
}

func (ar *archive) stop(job uint32) {
	if !ar.jobs[job] {
		return
	}
	delete(ar.jobs, job)
	go func() { _ = ar.a.call("archive.stop", map[string]any{"library": ar.lib, "job": job}, nil) }()
}

func (ar *archive) close() {
	ar.drop()
	for job := range ar.jobs {
		ar.stop(job)
	}
}

// wait は取り出しか読み込みが長引いたら text を出す。
func (ar *archive) wait(text string) {
	ar.calm = ar.vs.ctx.After(400*time.Millisecond, func() { ar.note.Set(text) })
}

func (ar *archive) settle() {
	ar.calm()
	ar.note.Set("")
}

// drop は取り出しか読み込みをやめる。
func (ar *archive) drop() {
	ar.stop(ar.taking)
	ar.settle()
}

func (ar *archive) move(at arcAt) {
	ar.drop()
	ar.at.Set(at)
}

// follow は見ているアーカイブの目次を読む。
func (ar *archive) follow() {
	ui.Watch(func() *arcBox { return ar.at.Get().box }, func(b, _ *arcBox) {
		if b.root == nil {
			ar.reload(b)
		}
	})
}

func (ar *archive) reload(b *arcBox) {
	b.state.Set(arcState{})
	ar.load(b, b.password.Peek(), func(error) {})
}

func (ar *archive) load(b *arcBox, password string, done func(error)) {
	ar.drop()
	ar.wait("アーカイブを読み込んでいます")
	var list []core.ArchiveEntry
	ar.taking = ar.run("archive.entries", b, password, nil, &list, func(err error) {
		ar.settle()
		_, need := core.PasswordOf(err)
		switch {
		case err == nil:
			if password != "" {
				ar.learn(b, password)
			}
			b.fill(list)
			b.state.Set(arcState{phase: arcReady})
			if ar.at.Peek().box == b {
				ar.at.Set(arcAt{box: b, dir: b.root})
			}
		case need:
			b.state.Set(arcState{phase: arcLocked})
		default:
			b.state.Set(arcState{phase: arcFailed, problem: err.Error()})
		}
		done(err)
	})
}

// take は it をコアに取り出させ、ファイルを読めるようにする。
func (ar *archive) take(it *Item, password string, then func(core.Extracted, error)) {
	ar.drop()
	ar.wait("ファイルを展開しています")
	e := it.Entry
	var out core.Extracted
	ar.taking = ar.run("archive.extract", e.box, password, map[string]any{"path": e.path}, &out, func(err error) {
		ar.settle()
		if err == nil {
			e.taken = true
			d := it.Data.Peek()
			d.FilePath = out.FilePath
			it.Data.Set(d)
		}
		then(out, err)
	})
}

func (ar *archive) learn(b *arcBox, password string) {
	ar.a.passwords[passwordKey{ar.lib, b.id}] = password
	b.password.Set(password)
}

// locked は it を開くのにパスワードの入力が要るか。
func (ar *archive) locked(it *Item) bool {
	e := it.Entry
	return e.encrypted && e.box.password.Get() == ""
}

// open は中のアーカイブならその中へ入り、ほかはその場で開く。
func (ar *archive) open(it *Item) {
	switch {
	case ar.locked(it):
		ar.askItem(it)
	case ar.a.isArchive(it):
		up := ar.at.Peek()
		ar.take(it, it.Entry.box.password.Peek(), func(out core.Extracted, err error) {
			if err != nil {
				ar.refused(it, err)
				return
			}
			ar.move(arcAt{box: ar.box(out.ID, titleOf(it.Data.Peek()), up)})
		})
	default:
		ar.show(it, 0)
	}
}

// show は it を出す。dir は前後へ送った向き。
func (ar *archive) show(it *Item, dir int) {
	ar.inner.dir.Set(dir)
	at := ar.at.Peek()
	at.open = it
	ar.move(at)
	d := it.Data.Peek()
	if k := kindOf(d); k == KindOther || k == KindImage && !containsFold(decodable, d.Ext) || it.Entry.taken {
		return
	}
	ar.take(it, it.Entry.box.password.Peek(), func(_ core.Extracted, err error) {
		if err != nil {
			ar.refused(it, err)
		}
	})
}

// refused は it を取り出せなかったとき。ファイルごとにパスワードが違うアーカイブでは、そのファイルの分を尋ねる。
func (ar *archive) refused(it *Item, err error) {
	open := ar.at.Peek().open == it
	if _, need := core.PasswordOf(err); need {
		if open {
			ar.back()
		}
		ar.askItem(it)
		return
	}
	text := "ファイルの展開に失敗しました：" + err.Error()
	if open {
		ar.note.Set(text)
	} else {
		ar.vs.ctx.Toast(text)
	}
}

func (ar *archive) askItem(it *Item) {
	ar.ask.Set(&arcAsk{name: titleOf(it.Data.Peek()), try: func(password string, done func(error)) {
		ar.take(it, password, func(_ core.Extracted, err error) {
			if err == nil {
				ar.learn(it.Entry.box, password)
			}
			done(err)
		})
	}, then: func() { ar.open(it) }})
}

func (ar *archive) askBox(b *arcBox) {
	ar.ask.Set(&arcAsk{name: b.name, try: func(password string, done func(error)) { ar.load(b, password, done) }, then: func() {}})
}

// back は 1 段戻る。いちばん外側にいれば false。
func (ar *archive) back() bool {
	at := ar.at.Peek()
	switch {
	case at.open != nil:
		id := at.open.ID
		ar.scrollTo(id)
		ar.returning = id
		at.open = nil
		ar.move(at)
		ar.vs.ctx.After(16*time.Millisecond, func() { ar.returning = "" })
	case at.dir != nil && at.dir.parent != nil:
		ar.from = at.dir.cardID()
		ar.move(arcAt{box: at.box, dir: at.dir.parent})
	case at.box.up.box != nil:
		ar.from = at.box.id
		ar.move(at.box.up)
	case ar.note.Peek() != "":
		ar.drop()
	default:
		return false
	}
	return true
}

// step は開いているファイルから前後へ送る。格子を見ていれば false。
func (ar *archive) step(n int) bool {
	to, inside := ar.stepTo(n)
	if to != nil {
		ar.show(to, n)
	}
	return inside
}

// stepTo は開いているファイルから n の向きに送る先。なければ nil。inside はファイルを開いていて、アーカイブの中で送るか。
func (ar *archive) stepTo(n int) (to *Item, inside bool) {
	at := ar.at.Get()
	if at.open == nil {
		return nil, false
	}
	list := ar.reach(at.dir)
	if j := slices.Index(list, at.open) + n; j >= 0 && j < len(list) {
		return list[j], true
	}
	return nil, true
}

// reach は前後へ送れるファイル。
func (ar *archive) reach(d *arcDir) []*Item {
	return slices.DeleteFunc(slices.Clone(d.files), ar.locked)
}

func (ar *archive) key(ev ui.KeyEvent) bool {
	if ar.inner.zoomKey(ev) {
		return true
	}
	if ev.Mods&(ui.Alt|ui.Cmd|ui.Shift) != 0 {
		return false
	}
	if ar.inner.player.key(ev) {
		return true
	}
	at := ar.at.Peek()
	switch ev.Key {
	case ui.KeyEscape:
		return ar.back()
	case ui.KeySpace:
		return at.open != nil && ar.back()
	case ui.KeyLeft, ui.KeyUp:
		return ar.step(-1)
	case ui.KeyRight, ui.KeyDown:
		return ar.step(1)
	case ui.KeyEnter:
		if at.box.state.Peek().phase == arcLocked {
			ar.askBox(at.box)
			return true
		}
	}
	return false
}

// followThumbs は見ているフォルダのファイルと、フォルダの表紙のサムネイルを頼む。場所を移ったら前の頼みを止める。
func (ar *archive) followThumbs() {
	type want struct {
		box      *arcBox
		dir      *arcDir
		password string
	}
	ui.Watch(func() want {
		at := ar.at.Get()
		return want{at.box, at.dir, at.box.password.Get()}
	}, func(w, _ want) {
		ar.stop(ar.thumbing)
		if w.dir == nil {
			return
		}
		var paths []string
		add := func(items []*Item) {
			for _, it := range items {
				if it.Data.Peek().Thumb == "" && (w.password != "" || !it.Entry.encrypted) {
					paths = append(paths, it.Entry.path)
				}
			}
		}
		add(w.dir.files)
		for _, d := range w.dir.dirs {
			add(d.faces)
		}
		if len(paths) > 0 {
			ar.thumbing = ar.run("archive.thumbnails", w.box, w.password, map[string]any{"paths": paths}, nil, func(error) {})
		}
	})
}

// thumbnail は中のファイルのサムネイルの知らせを受ける。続けて届くので、少し集めてから項目に当てて並べ直す。
func (ar *archive) thumbnail(lib string, t core.ArchiveThumb) {
	if lib != ar.lib || ar.boxes[t.ID] == nil {
		return
	}
	ar.news = append(ar.news, t)
	if len(ar.news) == 1 {
		ar.vs.ctx.After(100*time.Millisecond, ar.flush)
	}
}

func (ar *archive) flush() {
	reshape := false
	for _, t := range ar.news {
		it := ar.boxes[t.ID].files[t.Path]
		if it == nil {
			continue
		}
		old := it.Data.Peek()
		if t.Thumb == "" || t.Thumb == old.Thumb {
			continue
		}
		d := old
		d.Thumb, d.ThumbPath, d.Fit, d.Media = t.Thumb, t.ThumbPath, t.Fit, t.Media
		if t.Width > 0 && t.Height > 0 {
			d.Width, d.Height = t.Width, t.Height
		}
		it.Data.Set(d)
		reshape = reshape || aspectOf(old) != aspectOf(d)
	}
	ar.news = nil
	if reshape {
		ar.shapes.Set(ar.shapes.Peek() + 1)
	}
}

// sized はサムネイルより先に開いた画像の大きさを、読んだ画像から決める。
func (e *entry) sized(it *Item, b *ui.Bitmap) {
	d := it.Data.Peek()
	if d.Width > 0 && d.Height > 0 {
		return
	}
	d.Width, d.Height = b.Size()
	it.Data.Set(d)
	e.box.ar.shapes.Set(e.box.ar.shapes.Peek() + 1)
}

func (b *arcBox) fill(list []core.ArchiveEntry) {
	b.root = &arcDir{}
	b.files = make(map[string]*Item, len(list))
	dirs := map[string]*arcDir{"": b.root}
	for _, e := range list {
		parts := slices.DeleteFunc(strings.Split(e.Path, "/"), func(p string) bool { return p == "" || p == "." || p == ".." })
		if len(parts) == 0 {
			continue
		}
		at := b.root
		for i, name := range parts[:len(parts)-1] {
			path := strings.Join(parts[:i+1], "/")
			next := dirs[path]
			if next == nil {
				next = &arcDir{path: path, name: name, parent: at}
				dirs[path] = next
				at.dirs = append(at.dirs, next)
			}
			at = next
		}
		it := b.item(e, parts[len(parts)-1])
		b.files[e.Path] = it
		if b.ar.a.isArchive(it) {
			at.nested = append(at.nested, it)
		} else {
			at.files = append(at.files, it)
		}
	}
	// 全体を 1 つのフォルダに入れたアーカイブでは、そのフォルダの中を初めに出す
	for len(b.root.dirs) == 1 && len(b.root.files)+len(b.root.nested) == 0 {
		b.root = b.root.dirs[0]
		b.root.parent = nil
	}
	b.root.settle()
}

func (b *arcBox) item(e core.ArchiveEntry, file string) *Item {
	d := core.Item{ID: b.id + "!" + e.Path, Name: file}
	if i := strings.LastIndexByte(file, '.'); i > 0 {
		d.Name, d.Ext = file[:i], file[i+1:]
	}
	if strings.EqualFold(d.Ext, "md") && e.Size <= noteMax {
		d.Note, d.Ext = true, ""
	}
	it := newItem(b.ar.lib, d)
	it.Entry = &entry{box: b, path: e.Path, size: e.Size, encrypted: e.Encrypted, executable: e.Executable}
	return it
}

// settle は名前順に並べ、件数・大きさ・表紙を下のフォルダから求める。
func (d *arcDir) settle() {
	byName := func(x, y *Item) int { return naturalCompare(titleOf(x.Data.Peek()), titleOf(y.Data.Peek())) }
	slices.SortFunc(d.files, byName)
	slices.SortFunc(d.nested, byName)
	slices.SortFunc(d.dirs, func(x, y *arcDir) int { return naturalCompare(x.name, y.name) })
	for _, it := range d.files {
		if kindOf(it.Data.Peek()) < KindNote {
			d.media = append(d.media, it)
		}
	}
	for _, it := range slices.Concat(d.files, d.nested) {
		d.count++
		d.size += it.Entry.size
	}
	all := d.files
	for _, sub := range d.dirs {
		sub.settle()
		d.count += sub.count
		d.size += sub.size
		d.media = append(d.media, sub.media...)
		all = slices.Concat(all, sub.faces)
	}
	d.media = slices.Clip(d.media[:min(len(d.media), 4)])
	d.faces = d.media
	if len(d.faces) == 0 {
		d.faces = slices.Clip(all[:min(len(all), 4)])
	}
}

func (d *arcDir) cardID() string { return "dir:" + d.path }

// withoutFront は中の .md の前置き（YAML）を除く。ライブラリのノートではコアが除く。
func withoutFront(text string) string {
	for i, line := range strings.SplitAfter(text, "\n") {
		mark := strings.TrimRight(line, "\r\n")
		if i == 0 && mark != "---" {
			return text
		}
		if i > 0 && (mark == "---" || mark == "...") {
			_, body, _ := strings.Cut(text[3:], "\n"+line)
			return body
		}
	}
	return text
}

// naturalCompare は大文字と小文字を区別せず、数字の並びを数として比べる。
func naturalCompare(x, y string) int {
	a, b := strings.ToLower(x), strings.ToLower(y)
	digits := func(s string) int {
		n := 0
		for n < len(s) && s[n] >= '0' && s[n] <= '9' {
			n++
		}
		return n
	}
	for a != "" && b != "" {
		n, m := digits(a), digits(b)
		if n > 0 && m > 0 {
			p, q := strings.TrimLeft(a[:n], "0"), strings.TrimLeft(b[:m], "0")
			if c := cmp.Or(cmp.Compare(len(p), len(q)), strings.Compare(p, q)); c != 0 {
				return c
			}
			a, b = a[n:], b[m:]
			continue
		}
		if a[0] != b[0] {
			return cmp.Compare(a[0], b[0])
		}
		a, b = a[1:], b[1:]
	}
	return cmp.Or(cmp.Compare(len(a), len(b)), strings.Compare(x, y))
}
