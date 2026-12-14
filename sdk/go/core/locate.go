package core

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

var ErrStopped = errors.New("コアが起動していません")

var ErrMissing = errors.New("Patchouli のコアが見つかりません")

func PipeName() string {
	if p := os.Getenv("PATCHOULI_PIPE"); p != "" {
		return p
	}
	return Pipe
}

func Dial(onEvent func(Event), onClose func()) (*Conn, error) {
	rw, err := dialPipe(PipeName())
	if err != nil {
		return nil, err
	}
	return Open(rw, onEvent, onClose), nil
}

func exeName() string {
	if runtime.GOOS == "windows" {
		return "patchouli-core.exe"
	}
	return "patchouli-core"
}

// 開発版は core/target/debug のコアを、作業フォルダか実行ファイルの場所から上へたどって探す。
func Find() string {
	if p := os.Getenv("PATCHOULI_CORE"); p != "" {
		return p
	}
	if dir := installDir(); dir != "" {
		if p := filepath.Join(dir, exeName()); isFile(p) {
			return p
		}
	}
	if Pipe != "patchouli-core-debug" {
		return ""
	}
	var starts []string
	if wd, err := os.Getwd(); err == nil {
		starts = append(starts, wd)
	}
	if exe, err := os.Executable(); err == nil {
		starts = append(starts, filepath.Dir(exe))
	}
	for _, d := range starts {
		for range 8 {
			if p := filepath.Join(d, "core", "target", "debug", exeName()); isFile(p) {
				return p
			}
			up := filepath.Dir(d)
			if up == d {
				break
			}
			d = up
		}
	}
	return ""
}

func isFile(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

func Start(limit time.Duration) error {
	exe := Find()
	if exe == "" {
		return ErrMissing
	}
	cmd := exec.Command(exe)
	cmd.Dir = filepath.Dir(exe)
	detach(cmd, true)
	if err := cmd.Start(); err != nil {
		cmd = exec.Command(exe)
		cmd.Dir = filepath.Dir(exe)
		detach(cmd, false)
		if err := cmd.Start(); err != nil {
			return err
		}
	}
	go cmd.Wait()
	until := time.Now().Add(limit)
	for time.Now().Before(until) {
		if rw, err := dialPipe(PipeName()); err == nil {
			rw.Close()
			return nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	return errors.New("Patchouli のコアの起動に失敗しました")
}
