package main

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

type Appearance string

const (
	AppearanceSystem Appearance = "system"
	AppearanceLight  Appearance = "light"
	AppearanceDark   Appearance = "dark"
)

// Voile の状態。ライブラリには置かず、利用者の設定フォルダに置く。秘匿ライブラリの分は、ID と暗号化したものだけを持つ。
type State struct {
	Appearance Appearance `json:"appearance"`
	RowHeight  float64    `json:"rowHeight"`
	Sort       string     `json:"sort"`
	// Flat はフォルダを展開し、中のフォルダや項目もまとめて並べるか
	Flat        bool   `json:"flat"`
	Detail      bool   `json:"detail"`
	Sidebar     bool   `json:"sidebar"`
	LastLibrary string `json:"lastLibrary"`
	// ThumbAsJacket は音声に設定したサムネイルをジャケットにも適用するか
	ThumbAsJacket bool     `json:"thumbAsJacket"`
	Playback      Playback `json:"playback"`
	// Folded は右の列で畳んだ節の題名
	Folded []string `json:"folded,omitempty"`
	// Pins はライブラリの ID ごとのサイドバーのピン留め。保存するときは秘匿ライブラリの分を外す
	Pins map[string][]Pin `json:"pins,omitempty"`
	// RecentTags はライブラリの ID ごとの最近使用したタグ。新しい順に並べ、保存するときは秘匿ライブラリの分を外す
	RecentTags map[string][]string `json:"recentTags,omitempty"`
	// Smarts はライブラリの ID ごとのスマートフォルダ。秘匿ライブラリの分は入れず、SealedSmarts にコアで暗号化したものを持つ
	Smarts       map[string][]Smart `json:"smarts,omitempty"`
	SealedSmarts map[string]string  `json:"sealedSmarts,omitempty"`
	// Tray はトレイを置いた位置。中の項目は覚えない
	Tray TrayAt `json:"tray"`
}

// TrayAt はトレイを置いた位置。Right と Bottom は近い角で、X と Y はその角の側の、置ける範囲の端からの距離。
type TrayAt struct {
	Right  bool    `json:"right"`
	Bottom bool    `json:"bottom"`
	X      float32 `json:"x"`
	Y      float32 `json:"y"`
}

var trayHome = TrayAt{Right: true, Bottom: true, X: trayEdge, Y: trayEdge}

func defaultState() State {
	return State{Appearance: AppearanceSystem, RowHeight: rowTarget, Sort: "moved", Detail: true, Sidebar: true, ThumbAsJacket: true, Playback: defaultPlayback, Tray: trayHome}
}

// appName は状態の置き場・二重起動の判定・リンクのスキームに使う名前。開発版は本番と分ける。
func appName() string {
	if core.Pipe == "patchouli-core-debug" {
		return "Voile-debug"
	}
	return "Voile"
}

const stateFile = "state.json"

func loadState() State {
	st := defaultState()
	loadJSON(stateFile, &st)
	if st.RowHeight < rowLeast || st.RowHeight > rowMost {
		st.RowHeight = rowTarget
	}
	st.RowHeight = rowSnap(st.RowHeight)
	st.Playback = st.Playback.checked()
	if t := st.Tray; !(t.X >= 0 && t.Y >= 0 && t.X < 1e5 && t.Y < 1e5) {
		st.Tray = trayHome
	}
	return st
}

func saveState(st State) { _ = saveJSON(stateFile, st) }

// rowSnap は行の高さを rowLeast〜rowMost のいちばん近い段にする。
func rowSnap(h float64) float64 {
	return rowLeast + math.Round((min(max(h, rowLeast), rowMost)-rowLeast)/rowStep)*rowStep
}

// loadJSON は利用者の設定フォルダの name を v に読む。なければ v のままにする。
func loadJSON(name string, v any) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return
	}
	if data, err := os.ReadFile(filepath.Join(dir, appName(), name)); err == nil {
		_ = json.Unmarshal(data, v)
	}
}

func saveJSON(name string, v any) error {
	dir, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	p := filepath.Join(dir, appName(), name)
	_ = os.MkdirAll(filepath.Dir(p), 0o755)
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}
