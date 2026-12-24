package core

import (
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"
	"time"
)

// Phase はコアとの接続の段階。
type Phase int

const (
	PhaseConnecting Phase = iota
	// PhaseStarting は止まっていたコアを起こしている、PhaseWaiting は利用者の許可を待っている
	PhaseStarting
	PhaseWaiting
	PhaseReady
	// ここから下は、つながっていない。Connect でつなぎ直す
	PhaseStopped
	PhaseMissing
	PhaseDenied
	PhaseFailed
)

// Session はアプリからコアへの接続。止まっていれば起こし、許可を求め、切れたことを知らせる。
// OnPhase・OnLibraries・OnEvent は、どれも主スレッドではない所から呼ぶ。
type Session struct {
	// Name はアプリの名前、Permissions は求める権限、Events は libraries.changed と core.stopping のほかに受け取る知らせ
	Name        string
	Permissions []string
	Events      []string
	OnPhase     func(p Phase, err error)
	OnLibraries func([]Library)
	OnEvent     func(Event)

	mu    sync.Mutex
	conn  *Conn
	hello Hello
	live  atomic.Bool
}

// Hello はつないだときの答え。Content は中身を読む URL、Connection はこの接続の番号。
func (n *Session) Hello() Hello {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.hello
}

func (n *Session) Live() bool { return n.live.Load() }

func (n *Session) params() map[string]any {
	return map[string]any{"client": "app", "name": n.Name, "protocol": Protocol, "permissions": n.Permissions, "libraries": "*", "paths": true}
}

// Call はコアを呼ぶ。つながっていなければ ErrLost。主スレッドから呼ばない。
func (n *Session) Call(method string, params, out any) error {
	n.mu.Lock()
	c := n.conn
	n.mu.Unlock()
	if c == nil || !n.Live() {
		return ErrLost
	}
	return c.Call(method, params, out)
}

// Apart は専用の接続で呼ぶ。コアは 1 つの接続の呼び出しを順に処理するため、大きなファイルの取り込みのように長くかかるものに使う。
func (n *Session) Apart(method string, params, out any) error {
	c, err := Dial(func(Event) {}, func() {})
	if err != nil {
		return err
	}
	defer c.Close()
	if err := c.Call("hello", n.params(), nil); err != nil {
		return err
	}
	return c.Call(method, params, out)
}

// Connect はつなぎ、終わるまで待つ。前の接続は切る。
func (n *Session) Connect() {
	n.Close()
	n.OnPhase(PhaseConnecting, nil)
	c, err := Dial(n.event, n.closed)
	if errors.Is(err, ErrStopped) {
		n.OnPhase(PhaseStarting, nil)
		if err = Start(15 * time.Second); err == nil {
			c, err = Dial(n.event, n.closed)
		}
	}
	switch {
	case errors.Is(err, ErrMissing):
		n.OnPhase(PhaseMissing, err)
		return
	case errors.Is(err, ErrStopped):
		n.OnPhase(PhaseStopped, err)
		return
	case err != nil:
		n.OnPhase(PhaseFailed, err)
		return
	}
	n.mu.Lock()
	n.conn = c
	n.mu.Unlock()
	waiting := time.AfterFunc(600*time.Millisecond, func() { n.OnPhase(PhaseWaiting, nil) })
	var hello Hello
	err = c.Call("hello", n.params(), &hello)
	waiting.Stop()
	if err != nil {
		c.Close()
		if IsCode(err, CodeDenied) {
			n.OnPhase(PhaseDenied, err)
		} else {
			n.OnPhase(PhaseFailed, err)
		}
		return
	}
	_ = c.Call("subscribe", map[string]any{"events": append([]string{"libraries.changed", "core.stopping"}, n.Events...)}, nil)
	n.mu.Lock()
	n.hello = hello
	n.mu.Unlock()
	n.live.Store(true)
	n.OnLibraries(hello.Libraries)
	n.OnPhase(PhaseReady, nil)
}

// Close は接続を切る。切れたことは知らせない。
func (n *Session) Close() {
	n.live.Store(false)
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.conn != nil {
		n.conn.Close()
		n.conn = nil
	}
}

func (n *Session) closed() {
	if n.live.Swap(false) {
		n.OnPhase(PhaseStopped, errStopped)
	}
}

var errStopped = errors.New("コアが停止しました")

func (n *Session) event(e Event) {
	switch e.Event {
	case "libraries.changed":
		go func() {
			var list []Library
			if n.Call("libraries.list", map[string]any{}, &list) == nil {
				n.OnLibraries(list)
			}
		}()
	case "core.stopping":
		n.closed()
	case "data.changed":
		var ch DataChanged
		if json.Unmarshal(e.Data, &ch) == nil && ch.From != nil && *ch.From == n.Hello().Connection {
			return
		}
		n.OnEvent(e)
	default:
		n.OnEvent(e)
	}
}
