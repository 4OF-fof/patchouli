package main

import (
	"encoding/json"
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

// Voile の状態。ライブラリには置かず、利用者の設定フォルダに置く。秘匿ライブラリの分は ID だけを持つ。
type State struct {
	Appearance  Appearance `json:"appearance"`
	RowHeight   float64    `json:"rowHeight"`
	Sort        string     `json:"sort"`
	Detail      bool       `json:"detail"`
	Sidebar     bool       `json:"sidebar"`
	LastLibrary string     `json:"lastLibrary"`
	// Folded は右の列で畳んだ節の題名
	Folded []string `json:"folded,omitempty"`
	// Pins はライブラリの ID ごとのサイドバーのピン留め。保存するときは秘匿ライブラリの分を外す
	Pins map[string][]Pin `json:"pins,omitempty"`
	// RecentTags はライブラリの ID ごとの最近使用したタグ。新しい順に並べ、保存するときは秘匿ライブラリの分を外す
	RecentTags map[string][]string `json:"recentTags,omitempty"`
}

func defaultState() State {
	return State{Appearance: AppearanceSystem, RowHeight: rowTarget, Sort: "moved", Detail: true, Sidebar: true}
}

func statePath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	name := "Voile"
	if core.Pipe == "patchouli-core-debug" {
		name = "Voile-debug"
	}
	return filepath.Join(dir, name, "state.json")
}

func loadState() State {
	st := defaultState()
	p := statePath()
	if p == "" {
		return st
	}
	data, err := os.ReadFile(p)
	if err != nil {
		return st
	}
	_ = json.Unmarshal(data, &st)
	if st.RowHeight < 80 || st.RowHeight > 360 {
		st.RowHeight = rowTarget
	}
	return st
}

func saveState(st State) {
	p := statePath()
	if p == "" {
		return
	}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return
	}
	_ = os.MkdirAll(filepath.Dir(p), 0o755)
	tmp := p + ".tmp"
	if os.WriteFile(tmp, data, 0o644) == nil {
		_ = os.Rename(tmp, p)
	}
}
