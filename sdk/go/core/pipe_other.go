//go:build !windows

package core

import (
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"syscall"
)

func dialPipe(name string) (io.ReadWriteCloser, error) {
	dir := os.Getenv("XDG_RUNTIME_DIR")
	if dir == "" {
		dir = os.TempDir()
	}
	c, err := net.Dial("unix", filepath.Join(dir, name+".sock"))
	if errors.Is(err, syscall.ENOENT) || errors.Is(err, syscall.ECONNREFUSED) {
		return nil, ErrStopped
	}
	return c, err
}
