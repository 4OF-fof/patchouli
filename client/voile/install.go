package main

import (
	"fmt"
	"os"
	"slices"
	"time"

	"github.com/egoist/mygo"
)

// インストーラーとアンインストーラーから渡す引数。
const (
	argRegister  = "--register"
	argQuit      = "--quit"
	argUninstall = "--uninstall"
)

// quitWait は動いている Voile が終わるのを待つ長さ。
const quitWait = 30 * time.Second

// installStep は引数がインストーラーの手順なら行い、終了コードを返す。止められなければ 2、リンクの登録を変えられなければ 1。
func installStep(args []string) (code int, ok bool) {
	if len(args) != 1 {
		return 0, false
	}
	var err error
	switch args[0] {
	case argRegister:
		err = mygo.App.RegisterURLScheme(linkScheme())
	case argQuit, argUninstall:
		if !quitRunning() {
			fmt.Fprintln(os.Stderr, "Voile が終わりませんでした")
			return 2, true
		}
		if args[0] == argUninstall {
			err = mygo.App.UnregisterURLScheme(linkScheme())
		}
	default:
		return 0, false
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1, true
	}
	return 0, true
}

// quitRunning は動いている Voile に引数を渡して終わらせ、プロセスが終わるまで待つ。判定のロックはプロセスが終わるまで放されない。
func quitRunning() bool {
	done := make(chan struct{})
	go func() {
		for !mygo.App.RequestSingleInstanceLock() {
			time.Sleep(100 * time.Millisecond)
		}
		close(done)
	}()
	select {
	case <-done:
		return true
	case <-time.After(quitWait):
		return false
	}
}

// asksQuit はあとから起動した Voile の引数が、終わるように頼むものか。
func asksQuit(args []string) bool {
	return slices.Contains(args, argQuit) || slices.Contains(args, argUninstall)
}
