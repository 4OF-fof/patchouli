package main

import (
	"bytes"
	"container/list"
	"context"
	"fmt"
	"image"
	"io"
	"net/http"
	"os"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	_ "golang.org/x/image/bmp"
	_ "golang.org/x/image/webp"

	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

// bitmapCache は読み込んだ画像を読み元と大きさごとに持ち、古いものから手放す。読み込みは裏で並べて行う。
type bitmapCache struct {
	read    func(src string) ([]byte, error)
	mu      sync.Mutex
	entries map[picKey]*list.Element
	lru     *list.List
	// held は持っている画像の画素のバイト数
	held int
	// jobs は読み終えていない画像、queue はそのうち始めるのを待っているもの
	jobs  map[picKey]*loading
	queue []*loading
	// ahead はビューアごとの、これから先読みする画像。先に見せるものから並べる
	ahead map[any][]picKey
	// loads と aheads は動いている読み込みと先読みの数
	loads, aheads int
	// drawn は SVG に書いてある大きさ。ビットマップは読む大きさに広げて描くので、元の大きさがわからなくなる
	drawn map[string]ui.Size
}

// picKey は画像の読み元と、読む大きさ。長い辺が side を下回らない範囲で縮める（decodeNear）。
type picKey struct {
	src  string
	side int
}

type cached struct {
	key picKey
	bmp *ui.Bitmap
}

func (c *cached) bytes() int {
	w, h := c.bmp.Size()
	return w * h * 4
}

// loading は読み終えていない画像。先読みで、まだ見せる所がなければ waiters は空。
type loading struct {
	key     picKey
	waiters []waiter
	started bool
}

type waiter struct {
	ctx  context.Context
	post func(func())
	done func(*ui.Bitmap)
}

// wanted は読み終えるのを待っている所がまだあるか。
func (j *loading) wanted() bool {
	return slices.ContainsFunc(j.waiters, func(w waiter) bool { return w.ctx.Err() == nil })
}

const (
	// cacheLimit は bitmapCache が持つ画素のバイト数の上限
	cacheLimit = 640 << 20
	// loadsMost は見せる画像を同時に読む数
	loadsMost = 6
)

// aheadsMost は先読みを同時に行う数。画面を描く分の余力を残す。
var aheadsMost = max(2, min(runtime.NumCPU()/2, 8))

var httpClient = &http.Client{Timeout: 30 * time.Second}

func newBitmapCache(read func(src string) ([]byte, error)) *bitmapCache {
	return &bitmapCache{
		read:    read,
		entries: map[picKey]*list.Element{},
		lru:     list.New(),
		jobs:    map[picKey]*loading{},
		ahead:   map[any][]picKey{},
		drawn:   map[string]ui.Size{},
	}
}

func (c *bitmapCache) Get(src string, side int) *ui.Bitmap {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.touch(picKey{src, side})
}

// touch は持っている画像を返し、手放す順のいちばん後ろに回す。
func (c *bitmapCache) touch(key picKey) *ui.Bitmap {
	if e := c.entries[key]; e != nil {
		c.lru.MoveToFront(e)
		return e.Value.(*cached).bmp
	}
	return nil
}

// Load は src を長い辺が side くらいの画像にする。すでにあればそれを返して done は呼ばない。
// なければ nil を返し、読み終えたら post で主スレッドに戻して done に渡す。失敗したら nil を渡す。
// done をその場で呼ばないので、描画の途中から呼んでも signal を書かない。
func (c *bitmapCache) Load(src string, side int, post func(func()), done func(*ui.Bitmap)) *ui.Bitmap {
	return c.LoadWhile(context.Background(), picKey{src, side}, post, done)
}

// LoadWhile は Load と同じように読む。読み始める前に ctx が終わったら読まず、done も呼ばない。
func (c *bitmapCache) LoadWhile(ctx context.Context, key picKey, post func(func()), done func(*ui.Bitmap)) *ui.Bitmap {
	if key.src == "" {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if b := c.touch(key); b != nil {
		return b
	}
	j := c.jobs[key]
	if j == nil {
		j = &loading{key: key}
		c.jobs[key] = j
		c.queue = append(c.queue, j)
	}
	j.waiters = append(j.waiters, waiter{ctx, post, done})
	c.pump()
	return nil
}

// Ahead は owner が先読みする画像を keys に入れ替える。前に渡したもののうち、始めていないものはやめる。
func (c *bitmapCache) Ahead(owner any, keys []picKey) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, key := range slices.Backward(keys) {
		c.touch(key)
	}
	c.ahead[owner] = keys
	c.pump()
}

// pump は空いている分だけ読み始める。先読みは数を別に数え、見せる画像を待たせない。
func (c *bitmapCache) pump() {
	for len(c.queue) > 0 && c.loads < loadsMost {
		j := c.queue[0]
		c.queue = c.queue[1:]
		switch {
		case j.started:
		case j.wanted():
			c.start(j, &c.loads)
		default:
			delete(c.jobs, j.key)
		}
	}
	for c.aheads < aheadsMost {
		j := c.nextAhead()
		if j == nil {
			return
		}
		c.start(j, &c.aheads)
	}
}

// nextAhead は次に先読みする画像。読み終えたものと読んでいるものは飛ばし、なければ nil。
func (c *bitmapCache) nextAhead() *loading {
	for owner, keys := range c.ahead {
		for i, key := range keys {
			j := c.jobs[key]
			if c.entries[key] != nil || j != nil && j.started {
				continue
			}
			if j == nil {
				j = &loading{key: key}
				c.jobs[key] = j
			}
			c.ahead[owner] = keys[i+1:]
			return j
		}
		delete(c.ahead, owner)
	}
	return nil
}

// start は j を裏で読む。running は j を数える先。
func (c *bitmapCache) start(j *loading, running *int) {
	j.started = true
	*running++
	go func() {
		b := c.decode(j.key.src, j.key.side)
		c.mu.Lock()
		if b != nil {
			c.put(j.key, b)
		}
		delete(c.jobs, j.key)
		*running--
		c.pump()
		c.mu.Unlock()
		for _, w := range j.waiters {
			w.post(func() { w.done(b) })
		}
	}()
}

func (c *bitmapCache) put(key picKey, b *ui.Bitmap) {
	e := &cached{key, b}
	c.entries[key] = c.lru.PushFront(e)
	c.held += e.bytes()
	for c.held > cacheLimit && c.lru.Len() > 1 {
		old := c.lru.Remove(c.lru.Back()).(*cached)
		delete(c.entries, old.key)
		c.held -= old.bytes()
	}
}

// sizeOf は src から読んだ b の元の大きさ。縮めて読んだビットマップでは、縮めたあとの大きさになる。
func (c *bitmapCache) sizeOf(src string, b *ui.Bitmap) (w, h float32) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if z, ok := c.drawn[src]; ok {
		return z.Width, z.Height
	}
	bw, bh := b.Size()
	return float32(bw), float32(bh)
}

// decodedSrc はコアに PNG にしてもらう読み元の頭。「ライブラリ/更新日時/項目」を続ける。
const decodedSrc = "decoded:"

// fileSrc は元の画像のファイルの読み元の頭。「更新日時/パス」を続け、先読みしたあとにファイルが変わったら読み直す。
const fileSrc = "file:"

// pageSrc はコアに作ってもらうページの画像の読み元の頭。「ライブラリ/URL」を続ける。
const pageSrc = "page:"

func (a *App) readSource(src string) ([]byte, error) {
	if rest, ok := strings.CutPrefix(src, decodedSrc); ok {
		lib, rest, _ := strings.Cut(rest, "/")
		_, id, _ := strings.Cut(rest, "/")
		var r core.Bytes
		err := a.call("items.decoded", map[string]any{"library": lib, "id": id}, &r)
		return r.Data, err
	}
	if rest, ok := strings.CutPrefix(src, fileSrc); ok {
		_, path, _ := strings.Cut(rest, "/")
		return os.ReadFile(path)
	}
	if rest, ok := strings.CutPrefix(src, pageSrc); ok {
		lib, link, _ := strings.Cut(rest, "/")
		var r core.Bytes
		err := a.call("links.thumbnail", map[string]any{"library": lib, "url": link}, &r)
		return r.Data, err
	}
	if !strings.HasPrefix(src, "http://") && !strings.HasPrefix(src, "https://") {
		return os.ReadFile(src)
	}
	res, err := httpClient.Get(src)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s", res.Status)
	}
	return io.ReadAll(res.Body)
}

// decodeNear は data を、長い辺が side を下回らない範囲で縮めて読む。side より大きいまま返すことがあり、残りは描くときに縮める。
// ui.DecodeBitmapScaled は 1 画素に元の画素を整数個ずつ平均するので、1.2 倍のような半端な縮小では線が段になる。割り切れる縮小だけを任せる。
func decodeNear(data []byte, side int) (*ui.Bitmap, error) {
	if c, _, err := image.DecodeConfig(bytes.NewReader(data)); err == nil {
		if long := max(c.Width, c.Height); long > side {
			k := long / side
			side = (long + k - 1) / k
		}
	}
	return ui.DecodeBitmapScaled(data, side)
}

// decode は src を長い辺が side くらいの画像にする。SVG は拡大しても粗くならないので、いつも side まで広げて描く。
func (c *bitmapCache) decode(src string, side int) (b *ui.Bitmap) {
	data, err := c.read(src)
	if err != nil {
		return nil
	}
	if b, err := decodeNear(data, side); err == nil {
		return b
	}
	// SVG の中身は利用者のファイルなので、描く部品が落ちてもこの画像を出さないだけにする
	defer func() {
		if recover() != nil {
			b = nil
		}
	}()
	v, err := ui.ParseSVG(data)
	if err != nil {
		return nil
	}
	w, h := v.Size()
	if w <= 0 || h <= 0 {
		return nil
	}
	c.mu.Lock()
	c.drawn[src] = ui.Size{Width: w, Height: h}
	c.mu.Unlock()
	k := float32(side) / max(w, h)
	return ui.NewBitmap(v.Image(max(1, int(w*k+0.5)), max(1, int(h*k+0.5)), nil))
}

// thumbSource はサムネイルの読み元。パスを渡されていればパス、なければコアの HTTP。
// サムネイルがまだなく、元のファイルがそのまま読める画像なら元のファイルを読む。
func (a *App) thumbSource(it *Item, d core.Item) string {
	if d.Thumb != "" {
		if d.ThumbPath != "" {
			return d.ThumbPath
		}
		if e := it.Entry; e != nil {
			return core.ArchiveThumbURL(a.content, it.Lib, e.box.id, e.path, d.Thumb)
		}
		return core.ContentURL(a.content, it.Lib, it.ID, "thumb", d.Thumb)
	}
	if kindOf(d) == KindImage && containsFold(decodable, d.Ext) {
		return a.fileSource(it, d)
	}
	return ""
}

// fullSource は元の画像の読み元。Voile が読めない形式はコアに PNG にしてもらう。画像でなければ空。
// コアに頼むと時間がかかり、形式によっては失敗するので、届くまではサムネイルを出す。
func (a *App) fullSource(it *Item, d core.Item) string {
	switch {
	case kindOf(d) != KindImage:
		return ""
	case containsFold(decodable, d.Ext):
		if d.FilePath != "" {
			return fmt.Sprintf("%s%.0f/%s", fileSrc, d.Mtime, d.FilePath)
		}
		return a.fileSource(it, d)
	case it.Entry != nil || it.Trashed:
		return ""
	}
	return fmt.Sprintf("%s%s/%.0f/%s", decodedSrc, it.Lib, d.Mtime, it.ID)
}

// picSource は項目の画像の読み元。rough は full が届くまでと、full を読めなかったときに出す。
type picSource struct{ full, rough string }

// pictureOf は項目の画像の読み元を選ぶ。画像のファイルは元の画像、ほかの項目はサムネイルを読む。
func (a *App) pictureOf(it *Item, d core.Item) picSource {
	switch full := a.fullSource(it, d); {
	case full == "":
		return picSource{full: a.thumbSource(it, d)}
	case strings.HasPrefix(full, decodedSrc):
		return picSource{full: full, rough: a.thumbSource(it, d)}
	default:
		return picSource{full: full}
	}
}

func (a *App) fileSource(it *Item, d core.Item) string {
	if d.FilePath != "" {
		return d.FilePath
	}
	if a.content == "" || it.Trashed || !it.readable() {
		return ""
	}
	return core.ContentURL(a.content, it.Lib, it.ID, "file", fmt.Sprintf("%.0f", d.Mtime))
}

func containsFold(list []string, s string) bool {
	for _, x := range list {
		if strings.EqualFold(x, s) {
			return true
		}
	}
	return false
}
