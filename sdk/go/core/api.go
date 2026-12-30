package core

import (
	"encoding/json"
	"fmt"
	"net/url"
	"slices"
	"strings"
)

const Protocol = "1.0"

type Library struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Secret  bool   `json:"secret"`
	Open    bool   `json:"open"`
	Opening bool   `json:"opening"`
	Locked  bool   `json:"locked"`
}

type Hello struct {
	Protocol    string    `json:"protocol"`
	Version     string    `json:"version"`
	Permissions []string  `json:"permissions"`
	Libraries   []Library `json:"libraries"`
	Methods     []string  `json:"methods"`
	Content     string    `json:"content"`
	Paths       bool      `json:"paths"`
	Connection  uint64    `json:"connection"`
}

type Item struct {
	ID                string   `json:"id"`
	Note              bool     `json:"note"`
	Name              string   `json:"name"`
	Ext               string   `json:"ext"`
	Folder            string   `json:"folder"`
	Tags              []string `json:"tags"`
	Aliases           []string `json:"aliases"`
	Memo              string   `json:"memo"`
	URL               string   `json:"url"`
	Excerpt           string   `json:"excerpt"`
	Links             []string `json:"links"`
	Mtime             float64  `json:"mtime"`
	Added             string   `json:"added"`
	Width             int      `json:"width"`
	Height            int      `json:"height"`
	FilePath          string   `json:"filePath"`
	Thumb             string   `json:"thumb"`
	ThumbPath         string   `json:"thumbPath"`
	StandardThumb     string   `json:"standardThumb"`
	StandardThumbPath string   `json:"standardThumbPath"`
	WaveThumb         bool     `json:"waveThumb"`
	Fit               string   `json:"fit"`
	Media             string   `json:"media"`

	// CustomThumb は利用者が設定したサムネイル。なければ nil
	CustomThumb *CustomThumb `json:"customThumb"`

	// 名前空間ごとのアプリの値。使う名前空間だけをアプリの型に読む
	Custom map[string]json.RawMessage `json:"custom"`
}

type CustomThumb struct {
	Width  int `json:"width"`
	Height int `json:"height"`
	// Jacket は音声のジャケットにも使うか
	Jacket bool `json:"jacket"`
}

type Row struct {
	Label  string `json:"label"`
	Value  string `json:"value"`
	Filter string `json:"filter"`
}

type Details struct {
	ID   string `json:"id"`
	Size int64  `json:"size"`
	Rows []Row  `json:"rows"`
	URL  string `json:"url"`
}

type Folder struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Parent string `json:"parent"`
}

// Paths はフォルダの ID から、外側から並べた名前の道筋を引く表を作る。コアは道筋を返さない。
func Paths(folders []Folder) map[string][]string {
	by := make(map[string]Folder, len(folders))
	for _, f := range folders {
		by[f.ID] = f
	}
	out := make(map[string][]string, len(folders))
	for _, f := range folders {
		path := []string{f.Name}
		for p := f.Parent; p != "" && len(path) <= len(folders); {
			up, ok := by[p]
			if !ok {
				break
			}
			path = append(path, up.Name)
			p = up.Parent
		}
		slices.Reverse(path)
		out[f.ID] = path
	}
	return out
}

type Snapshot struct {
	Items   []Item   `json:"items"`
	Folders []Folder `json:"folders"`
	Orphans []Orphan `json:"orphans"`
	Formats []Format `json:"formats"`
}

// Format はコアが扱える拡張子。Plugin と Name は受け持つプラグインの ID と名前で、コアが自分で読む形式では Plugin が空。
// Archive は、中のファイルの一覧と取り出しができるか
type Format struct {
	Ext       string `json:"ext"`
	Plugin    string `json:"plugin"`
	Name      string `json:"name"`
	Thumbnail bool   `json:"thumbnail"`
	Decoded   bool   `json:"decoded"`
	Link      bool   `json:"link"`
	Archive   bool   `json:"archive"`
}

// Orphan は本体のファイルやフォルダが見つからない情報（.meta）。Meta は .meta の場所で、orphans.relink と orphans.discard に渡す。
// Kind は asset・folderItem（フォルダの素材）・group（フォルダ）。Candidates は同じ場所にある、付け直せる先の名前
type Orphan struct {
	Meta       string   `json:"meta"`
	Name       string   `json:"name"`
	Place      string   `json:"place"`
	Kind       string   `json:"kind"`
	Candidates []string `json:"candidates"`
}

type FolderList struct {
	Folders []Folder `json:"folders"`
}

// Changed の Folders と Orphans は、変わらなければ nil、1 つもなくなったら長さ 0
type Changed struct {
	Items       []Item   `json:"items"`
	Removed     []string `json:"removed"`
	Folders     []Folder `json:"folders"`
	Orphans     []Orphan `json:"orphans"`
	Reset       bool     `json:"reset"`
	Suggestions *struct {
		Items []string `json:"items"`
	} `json:"suggestions"`
	Details *struct {
		ID   string `json:"id"`
		Rows []Row  `json:"rows"`
	} `json:"details"`
}

// ArchiveEntry はアーカイブの中のファイル。Executable は OS がそのまま実行する形式か
type ArchiveEntry struct {
	Path       string `json:"path"`
	Size       int64  `json:"size"`
	Encrypted  bool   `json:"encrypted"`
	Executable bool   `json:"executable"`
}

type Extracted struct {
	ID       string `json:"id"`
	FilePath string `json:"filePath"`
}

// ArchiveThumb はアーカイブの中のファイルのサムネイル。Thumb が空なら作れなかった
type ArchiveThumb struct {
	Job       uint32 `json:"job"`
	ID        string `json:"id"`
	Path      string `json:"path"`
	Thumb     string `json:"thumb"`
	ThumbPath string `json:"thumbPath"`
	Width     int    `json:"width"`
	Height    int    `json:"height"`
	Wave      bool   `json:"wave"`
	Fit       string `json:"fit"`
	Media     string `json:"media"`
}

type Thumbnail struct {
	ID            string       `json:"id"`
	Thumb         string       `json:"thumb"`
	StandardThumb string       `json:"standardThumb"`
	Custom        *CustomThumb `json:"custom"`
	Width         int          `json:"width"`
	Height        int          `json:"height"`
	Failed        bool         `json:"failed"`
	Name          string       `json:"name"`
	Ext           string       `json:"ext"`
	Fit           string       `json:"fit"`
	Media         string       `json:"media"`

	// Archive はアーカイブの中のファイルの知らせ。このときほかの欄は空
	Archive *ArchiveThumb `json:"archive"`
}

type Trashed struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Ext      string `json:"ext"`
	Note     bool   `json:"note"`
	Folder   bool   `json:"folder"`
	Parent   string `json:"parent"`
	FilePath string `json:"filePath"`
	At       string `json:"at"`

	// 作ってあるサムネイル。Item の同じ名前の欄と同じ形で、なければ空
	Thumb             string       `json:"thumb"`
	ThumbPath         string       `json:"thumbPath"`
	StandardThumb     string       `json:"standardThumb"`
	StandardThumbPath string       `json:"standardThumbPath"`
	WaveThumb         bool         `json:"waveThumb"`
	CustomThumb       *CustomThumb `json:"customThumb"`
	Fit               string       `json:"fit"`
	Media             string       `json:"media"`
	Width             int          `json:"width"`
	Height            int          `json:"height"`
}

type Notice struct {
	ID    string `json:"id"`
	Level string `json:"level"`
	Text  string `json:"text"`
	Count int    `json:"count"`
}

type Work struct {
	Count   int      `json:"count"`
	Added   []string `json:"added"`
	Removed []string `json:"removed"`
}

type WorkEvent struct {
	Thumbnails      Work `json:"thumbnails"`
	QuietThumbnails Work `json:"quietThumbnails"`
	Waveforms       Work `json:"waveforms"`
	Inspections     Work `json:"inspections"`
}

// Bytes は items.decoded や items.waveform のように、ファイルの中身を返す操作の返事。
type Bytes struct {
	Data []byte `json:"data"`
}

// Page は links.page が返すページの情報。
type Page struct {
	URL         string `json:"url"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Image       string `json:"image"`
}

type Imported struct {
	Items    []Item   `json:"items"`
	Skipped  int      `json:"skipped"`
	Failed   []string `json:"failed"`
	Canceled bool     `json:"canceled"`
}

type Confirm struct {
	Kind  string   `json:"kind"`
	Names []string `json:"names"`
}

func ConfirmOf(err error) (Confirm, bool) {
	var c Confirm
	e, ok := err.(*Error)
	if !ok || e.Code != CodeConfirm || json.Unmarshal(e.Data, &c) != nil {
		return c, false
	}
	return c, true
}

// PasswordOf は err がアーカイブのパスワードを求めるものか。wrong は、渡したパスワードが違っていたか。
func PasswordOf(err error) (wrong, ok bool) {
	e, is := err.(*Error)
	if !is || e.Code != CodePassword {
		return false, false
	}
	var d struct {
		Wrong bool `json:"wrong"`
	}
	_ = json.Unmarshal(e.Data, &d)
	return d.Wrong, true
}

// DataFile はアプリの置き場にあるファイル。Path は / 区切り
type DataFile struct {
	Path  string  `json:"path"`
	Size  int64   `json:"size"`
	Mtime float64 `json:"mtime"`
}

type DataList struct {
	Files []DataFile `json:"files"`
}

// DataChanged は data.changed の中身。From は変えた接続の番号で、コアの外での変更なら nil。Paths にはフォルダも入る
type DataChanged struct {
	From  *uint64  `json:"from"`
	Paths []string `json:"paths"`
}

func ContentURL(base, library, id, part, version string) string {
	u := fmt.Sprintf("%s%s/%s/%s", base, url.PathEscape(library), url.PathEscape(id), part)
	if version != "" {
		u += "?v=" + url.QueryEscape(version)
	}
	return u
}

// DataURL はアプリの置き場の path を読む URL。
func DataURL(base, library, path string) string {
	return fmt.Sprintf("%s%s/data?path=%s", base, url.PathEscape(library), escapeQuery(path))
}

// ArchiveThumbURL はアーカイブ id の中の path のサムネイルの URL。
func ArchiveThumbURL(base, library, id, path, version string) string {
	return ContentURL(base, library, id, "archive", version) + "&path=" + escapeQuery(path)
}

// escapeQuery はクエリの値にする。コアは「+」を空白に戻さないので %20 で渡す。
func escapeQuery(s string) string {
	return strings.ReplaceAll(url.QueryEscape(s), "+", "%20")
}
