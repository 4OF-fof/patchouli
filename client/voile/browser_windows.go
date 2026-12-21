package main

import (
	"cmp"
	"os"
	"slices"
	"strings"

	"golang.org/x/sys/windows/registry"
)

const startMenuInternet = `SOFTWARE\Clients\StartMenuInternet`

// installedBrowsers は Windows に登録されているブラウザを名前順に返す。
func installedBrowsers() []browserApp {
	var out []browserApp
	for _, root := range []registry.Key{registry.CURRENT_USER, registry.LOCAL_MACHINE} {
		k, err := registry.OpenKey(root, startMenuInternet, registry.ENUMERATE_SUB_KEYS)
		if err != nil {
			continue
		}
		keys, _ := k.ReadSubKeyNames(-1)
		k.Close()
		for _, key := range keys {
			// Internet Explorer は起動すると Edge に切り替わる
			if strings.EqualFold(key, "IEXPLORE.EXE") {
				continue
			}
			b, ok := registeredBrowser(root, key)
			if ok && !slices.ContainsFunc(out, func(o browserApp) bool { return strings.EqualFold(o.path, b.path) }) {
				out = append(out, b)
			}
		}
	}
	slices.SortFunc(out, func(x, y browserApp) int { return cmp.Compare(strings.ToLower(x.name), strings.ToLower(y.name)) })
	return out
}

func registeredBrowser(root registry.Key, key string) (browserApp, bool) {
	base := startMenuInternet + `\` + key
	line := regString(root, base+`\shell\open\command`)
	path := exePath(line)
	if path == "" {
		return browserApp{}, false
	}
	if _, err := os.Stat(path); err != nil {
		return browserApp{}, false
	}
	name := regString(root, base)
	if name == "" || strings.HasPrefix(name, "@") {
		name = key
	}
	return browserApp{name: name, path: path}, true
}

// regString はキーの既定の値。
func regString(root registry.Key, path string) string {
	k, err := registry.OpenKey(root, path, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer k.Close()
	v, kind, err := k.GetStringValue("")
	if err != nil {
		return ""
	}
	if kind == registry.EXPAND_SZ {
		if x, err := registry.ExpandString(v); err == nil {
			v = x
		}
	}
	return strings.TrimSpace(v)
}

// exePath はコマンドの行の先頭の実行ファイル。
func exePath(line string) string {
	if rest, ok := strings.CutPrefix(line, `"`); ok {
		p, _, _ := strings.Cut(rest, `"`)
		return p
	}
	if i := strings.Index(strings.ToLower(line), ".exe"); i >= 0 {
		return line[:i+4]
	}
	return line
}
