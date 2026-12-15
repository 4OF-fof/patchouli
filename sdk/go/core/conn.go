package core

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
	"sync/atomic"
)

type Event struct {
	Event   string          `json:"event"`
	Library string          `json:"library"`
	Data    json.RawMessage `json:"data"`
}

type Error struct {
	Code    int64           `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
}

func (e *Error) Error() string { return e.Message }

const (
	CodeFailed   = -32000
	CodeDenied   = -32001
	CodeProtocol = -32002
	CodeConfirm  = -32003
	CodeClosed   = -32004
	CodePassword = -32005
)

func IsCode(err error, code int64) bool {
	var e *Error
	return errors.As(err, &e) && e.Code == code
}

var ErrLost = errors.New("コアとの接続が切れました")

type reply struct {
	result json.RawMessage
	err    error
}

type Conn struct {
	rw      io.ReadWriteCloser
	wmu     sync.Mutex
	pmu     sync.Mutex
	pending map[int64]chan reply
	next    atomic.Int64
	closed  atomic.Bool
}

func Open(rw io.ReadWriteCloser, onEvent func(Event), onClose func()) *Conn {
	c := &Conn{rw: rw, pending: map[int64]chan reply{}}
	go c.read(onEvent, onClose)
	return c
}

func (c *Conn) read(onEvent func(Event), onClose func()) {
	r := bufio.NewReaderSize(c.rw, 1<<20)
	for {
		line, err := r.ReadBytes('\n')
		if len(line) > 0 {
			c.handle(line, onEvent)
		}
		if err != nil {
			break
		}
	}
	c.closed.Store(true)
	c.pmu.Lock()
	for id, ch := range c.pending {
		ch <- reply{err: ErrLost}
		delete(c.pending, id)
	}
	c.pmu.Unlock()
	onClose()
}

func (c *Conn) handle(line []byte, onEvent func(Event)) {
	var msg struct {
		ID     *int64          `json:"id"`
		Method string          `json:"method"`
		Params json.RawMessage `json:"params"`
		Result json.RawMessage `json:"result"`
		Error  *Error          `json:"error"`
	}
	if json.Unmarshal(line, &msg) != nil {
		return
	}
	if msg.Method == "event" {
		var e Event
		if json.Unmarshal(msg.Params, &e) == nil {
			onEvent(e)
		}
		return
	}
	if msg.ID == nil {
		return
	}
	c.pmu.Lock()
	ch := c.pending[*msg.ID]
	delete(c.pending, *msg.ID)
	c.pmu.Unlock()
	if ch == nil {
		return
	}
	if msg.Error != nil {
		ch <- reply{err: msg.Error}
		return
	}
	ch <- reply{result: msg.Result}
}

func (c *Conn) Call(method string, params any, out any) error {
	if c.closed.Load() {
		return ErrLost
	}
	if params == nil {
		params = map[string]any{}
	}
	id := c.next.Add(1)
	ch := make(chan reply, 1)
	c.pmu.Lock()
	c.pending[id] = ch
	c.pmu.Unlock()
	line, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
	if err != nil {
		c.forget(id)
		return err
	}
	c.wmu.Lock()
	_, err = c.rw.Write(append(line, '\n'))
	c.wmu.Unlock()
	if err != nil {
		c.forget(id)
		return ErrLost
	}
	r := <-ch
	if r.err != nil {
		return r.err
	}
	if out == nil || len(r.result) == 0 {
		return nil
	}
	if err := json.Unmarshal(r.result, out); err != nil {
		return fmt.Errorf("%s の応答の読み込みに失敗しました：%w", method, err)
	}
	return nil
}

func (c *Conn) forget(id int64) {
	c.pmu.Lock()
	delete(c.pending, id)
	c.pmu.Unlock()
}

func (c *Conn) Close() { c.rw.Close() }

func (c *Conn) Closed() bool { return c.closed.Load() }
