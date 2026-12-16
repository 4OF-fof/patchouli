package main

import (
	"container/list"
	"fmt"
	"io"
	"net/http"
	"os"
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
	entries map[string]*list.Element
	lru     *list.List
	// held は持っている画像の画素のバイト数
	held     int
	inflight map[string][]func(*ui.Bitmap)
	sem      chan struct{}
	// drawn は SVG に書いてある大きさ。ビットマップは読む大きさに広げて描くので、元の大きさがわからなくなる
	drawn map[string]ui.Size
}

type cached struct {
	key string
	bmp *ui.Bitmap
}

func (c *cached) bytes() int {
	w, h := c.bmp.Size()
	return w * h * 4
}

// cacheLimit は bitmapCache が持つ画素のバイト数の上限
const cacheLimit = 640 << 20

var httpClient = &http.Client{Timeout: 30 * time.Second}

func newBitmapCache(read func(src string) ([]byte, error)) *bitmapCache {
	return &bitmapCache{
		read:     read,
		entries:  map[string]*list.Element{},
		lru:      list.New(),
		inflight: map[string][]func(*ui.Bitmap){},
		sem:      make(chan struct{}, 6),
		drawn:    map[string]ui.Size{},
	}
}

func cacheKey(src string, side int) string { return fmt.Sprintf("%d|%s", side, src) }

func (c *bitmapCache) Get(src string, side int) *ui.Bitmap {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e := c.entries[cacheKey(src, side)]; e != nil {
		c.lru.MoveToFront(e)
		return e.Value.(*cached).bmp
	}
	return nil
}

// Load は src を長い辺が side 以下の画像にする。すでにあればそれを返して done は呼ばない。
// なければ nil を返し、読み終えたら post で主スレッドに戻して done に渡す。失敗したら nil を渡す。
// done をその場で呼ばないので、描画の途中から呼んでも signal を書かない。
func (c *bitmapCache) Load(src string, side int, post func(func()), done func(*ui.Bitmap)) *ui.Bitmap {
	if src == "" {
		return nil
	}
	if b := c.Get(src, side); b != nil {
		return b
	}
	key := cacheKey(src, side)
	c.mu.Lock()
	waiting, busy := c.inflight[key]
	c.inflight[key] = append(waiting, done)
	c.mu.Unlock()
	if busy {
		return nil
	}
	go func() {
		c.sem <- struct{}{}
		b := c.decode(src, side)
		<-c.sem
		c.mu.Lock()
		if b != nil {
			e := &cached{key, b}
			c.entries[key] = c.lru.PushFront(e)
			c.held += e.bytes()
			for c.held > cacheLimit && c.lru.Len() > 1 {
				old := c.lru.Remove(c.lru.Back()).(*cached)
				delete(c.entries, old.key)
				c.held -= old.bytes()
			}
		}
		fns := c.inflight[key]
		delete(c.inflight, key)
		c.mu.Unlock()
		post(func() {
			for _, fn := range fns {
				fn(b)
			}
		})
	}()
	return nil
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

// decode は src を長い辺が side 以下の画像にする。SVG は拡大しても粗くならないので、いつも side まで広げて描く。
func (c *bitmapCache) decode(src string, side int) (b *ui.Bitmap) {
	data, err := c.read(src)
	if err != nil {
		return nil
	}
	if b, err := ui.DecodeBitmapScaled(data, side); err == nil {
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
