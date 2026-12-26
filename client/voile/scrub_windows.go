package main

import (
	"syscall"
	"unsafe"

	"github.com/egoist/mygo/ui"
)

// seeking は p が送った先の映像をまだ用意しているか。VideoPlayer からは分からないので、IMFMediaEngine の IsSeeking を呼ぶ。
func seeking(p *ui.VideoPlayer) bool {
	engine := p.NativePlayer()
	if engine == 0 {
		return false
	}
	const isSeeking = 15
	at := func(a uintptr) uintptr { return **(**uintptr)(unsafe.Pointer(&a)) }
	r, _, _ := syscall.SyscallN(at(at(engine)+isSeeking*unsafe.Sizeof(engine)), engine)
	return int32(r) != 0
}
