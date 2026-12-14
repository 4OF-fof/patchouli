//go:build !windows

package core

import (
	"os/exec"
	"syscall"
)

func installDir() string { return "" }

func detach(cmd *exec.Cmd, _ bool) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
}
