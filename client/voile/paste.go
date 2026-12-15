package main

import (
	"encoding/base64"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

// paste はクリップボードのファイル・画像・URL を見ている場所へ取り込む。ブラウザで画像をコピーすると画像と文字の両方が載るので、画像を先に見る。
func (a *App) paste() {
	lib, folder := a.importPlace()
	if lib == "" || a.where.Peek().Kind == PlaceTrash {
		return
	}
	if paths, err := mygo.Clipboard.ReadFiles(); err == nil && len(paths) > 0 {
		a.importPaths(lib, folder, paths)
		return
	}
	if png, err := mygo.Clipboard.ReadFormat(transfer.PNG); err == nil && len(png) > 0 {
		a.importEach(lib, folder, "クリップボードの画像を取り込んでいます", []importCall{{"items.importData", map[string]any{
			"name": "クリップボード " + time.Now().Format("2006-01-02 15-04-05") + ".png",
			"data": base64.StdEncoding.EncodeToString(png),
		}}})
		return
	}
	text, _ := mygo.Clipboard.ReadFormat(transfer.Text)
	if urls := urlLines(string(text)); len(urls) > 0 {
		a.importURLs(lib, folder, urls)
		return
	}
	a.ctx.Toast("クリップボードに取り込めるファイル・画像・URL がありません")
}

// urlLines は 1 行に 1 つずつ http か https の URL を書いた文字列の URL。ほかの文が混じっていれば nil。
func urlLines(text string) []string {
	var out []string
	for line := range strings.Lines(text) {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		u, err := url.Parse(line)
		if err != nil || u.Host == "" || u.Scheme != "http" && u.Scheme != "https" || strings.ContainsAny(line, " \t") {
			return nil
		}
		out = append(out, line)
	}
	return out
}

func (a *App) importURLs(lib, folder string, urls []string) {
	a.busy.Set("URL を確認しています")
	go func() {
		calls := make([]importCall, len(urls))
		for i, u := range urls {
			method := "items.addLink"
			if mediaURL(u) {
				method = "items.importUrl"
			}
			calls[i] = importCall{method, map[string]any{"url": u}}
		}
		a.post(func() { a.importEach(lib, folder, "URL を取り込んでいます", calls) })
	}()
}

var urlClient = &http.Client{Timeout: 10 * time.Second}

// mediaURL は u がページでなく画像・動画・音声のファイルを指すか。拡張子で決まらなければ、応答の形式だけを見る。
func mediaURL(u string) bool {
	if p, err := url.Parse(u); err == nil {
		ext := strings.ToLower(strings.TrimPrefix(path.Ext(p.Path), "."))
		if slices.Contains(imageExts, ext) || slices.Contains(videoExts, ext) || slices.Contains(audioExts, ext) {
			return true
		}
	}
	res, err := urlClient.Get(u)
	if err != nil {
		return false
	}
	res.Body.Close()
	kind, _, _ := strings.Cut(res.Header.Get("Content-Type"), "/")
	return res.StatusCode == http.StatusOK && (kind == "image" || kind == "video" || kind == "audio")
}

// importCall は 1 件ずつ取り込むコアの呼び出し。
type importCall struct {
	method string
	params map[string]any
}

// importEach は calls を順に送り、取り込めたものをまとめて 1 度の取り込みとして扱う。
func (a *App) importEach(lib, folder, busy string, calls []importCall) {
	a.busy.Set(busy)
	go func() {
		var r core.Imported
		var first error
		var next func(i int)
		next = func(i int) {
			if i == len(calls) {
				a.post(func() {
					a.busy.Set("")
					if len(r.Items) == 0 && first != nil {
						a.fail("取り込みに失敗しました", first)
						return
					}
					a.imported(lib, r)
				})
				return
			}
			a.confirmed(func(purge bool) error {
				p := withFolder(map[string]any{"library": lib, "purgeTrashed": purge}, folder)
				maps.Copy(p, calls[i].params)
				var it core.Item
				err := a.call(calls[i].method, p, &it)
				if err == nil {
					r.Items = append(r.Items, it)
				}
				return err
			}, func(err error) {
				if err != nil && err != errCanceled {
					r.Failed = append(r.Failed, fmt.Sprint(calls[i].params["url"]))
					if first == nil {
						first = err
					}
				}
				go next(i + 1)
			})
		}
		next(0)
	}()
}
