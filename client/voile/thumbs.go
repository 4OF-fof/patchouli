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
	mu       sync.Mutex
	entries  map[string]*list.Element
	lru      *list.List
	limit    int
	inflight map[string][]func(*ui.Bitmap)
	sem      chan struct{}
}

type cached struct {
	key string
	bmp *ui.Bitmap
}

var httpClient = &http.Client{Timeout: 30 * time.Second}

func newBitmapCache() *bitmapCache {
	return &bitmapCache{
		entries:  map[string]*list.Element{},
		lru:      list.New(),
		limit:    900,
		inflight: map[string][]func(*ui.Bitmap){},
		sem:      make(chan struct{}, 6),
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
		b := decode(src, side)
		<-c.sem
		c.mu.Lock()
		if b != nil {
			c.entries[key] = c.lru.PushFront(&cached{key, b})
			for c.lru.Len() > c.limit {
				old := c.lru.Back()
				c.lru.Remove(old)
				delete(c.entries, old.Value.(*cached).key)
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

func readSource(src string) ([]byte, error) {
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

func decode(src string, side int) *ui.Bitmap {
	data, err := readSource(src)
	if err != nil {
		return nil
	}
	b, err := ui.DecodeBitmapScaled(data, side)
	if err != nil {
		return nil
	}
	return b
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
