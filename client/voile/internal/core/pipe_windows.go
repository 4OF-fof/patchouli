package core

import (
	"errors"
	"io"
	"os"
	"time"

	"golang.org/x/sys/windows"
)

// 同期のハンドルでは待っている読み取りが書き込みを止めるので、非同期の I/O で開いて Go のランタイムに任せる。
func dialPipe(name string) (io.ReadWriteCloser, error) {
	path, err := windows.UTF16PtrFromString(`\\.\pipe\` + name)
	if err != nil {
		return nil, err
	}
	for range 50 {
		h, err := windows.CreateFile(path, windows.GENERIC_READ|windows.GENERIC_WRITE, 0, nil,
			windows.OPEN_EXISTING, windows.FILE_FLAG_OVERLAPPED, 0)
		if err == nil {
			return os.NewFile(uintptr(h), name), nil
		}
		switch {
		case errors.Is(err, windows.ERROR_FILE_NOT_FOUND):
			return nil, ErrStopped
		case errors.Is(err, windows.ERROR_PIPE_BUSY):
			time.Sleep(40 * time.Millisecond)
		default:
			return nil, err
		}
	}
	return nil, errors.New("コアのパイプが混み合っています")
}
