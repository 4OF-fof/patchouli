package core

import (
	"encoding/json"
	"fmt"
	"net/url"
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
	Mtime             float64  `json:"mtime"`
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
}

type Folder struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	Parent string   `json:"parent"`
	Path   []string `json:"path"`
	Count  int      `json:"count"`
}

type Snapshot struct {
	Items     []Item            `json:"items"`
	Folders   []Folder          `json:"folders"`
	TagCovers map[string]string `json:"tagCovers"`
}

type Changed struct {
	Items       []Item            `json:"items"`
	Removed     []string          `json:"removed"`
	Folders     []Folder          `json:"folders"`
	TagCovers   map[string]string `json:"tagCovers"`
	Reset       bool              `json:"reset"`
	Suggestions *struct {
		Items []string `json:"items"`
	} `json:"suggestions"`
}

type Thumbnail struct {
	ID            string `json:"id"`
	Thumb         string `json:"thumb"`
	StandardThumb string `json:"standardThumb"`
	Width         int    `json:"width"`
	Height        int    `json:"height"`
	Failed        bool   `json:"failed"`
	Name          string `json:"name"`
	Ext           string `json:"ext"`
	Fit           string `json:"fit"`
	Media         string `json:"media"`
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

// CrossHit は libraries.search の当たり。並びはコアが決めた順。
type CrossHit struct {
	Library string  `json:"library"`
	Score   float64 `json:"score"`
	Item    Item    `json:"item"`
}

type Imported struct {
	Items   []Item   `json:"items"`
	Skipped int      `json:"skipped"`
	Failed  []string `json:"failed"`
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

func ContentURL(base, library, id, part, version string) string {
	u := fmt.Sprintf("%s%s/%s/%s", base, url.PathEscape(library), url.PathEscape(id), part)
	if version != "" {
		u += "?v=" + url.QueryEscape(version)
	}
	return u
}
