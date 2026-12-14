package core

import (
	"os"
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

func installDir() string {
	k, err := registry.OpenKey(registry.CURRENT_USER, `Software\`+Ident, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer k.Close()
	p, _, err := k.GetStringValue("Path")
	if err != nil {
		return ""
	}
	if st, err := os.Stat(p); err != nil || !st.IsDir() {
		return ""
	}
	return p
}

// 呼んだものがジョブに入っているとジョブと一緒に終わらされるので、まずジョブから切り離して起こす。
// 切り離しを許さないジョブでは失敗するので、そのときは breakaway を false にして起こし直す。
func detach(cmd *exec.Cmd, breakaway bool) {
	flags := uint32(windows.DETACHED_PROCESS | windows.CREATE_NEW_PROCESS_GROUP)
	if breakaway {
		flags |= windows.CREATE_BREAKAWAY_FROM_JOB
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: flags, HideWindow: true}
}
