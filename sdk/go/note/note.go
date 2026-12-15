// Package note はノートの同時編集。本文を Yjs で持ち、画面での入力をコアに送り、ほかの参加者の変更を画面に当てる。
//
// New で作って知らせの届け先（Receive）につないでから、Join で参加する。画面の本文が変わるたびに Changed を、
// カーソルが動いたら SetCursor を呼ぶ。接続が切れている間も入力でき、つなぎ直して Join を呼ぶと、その間の変更を送る。
package note

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"hash/maphash"
	"slices"

	"github.com/Deln0r/ygo"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

const (
	eventUpdate    = "note.update"
	eventAwareness = "note.awareness"
)

// Events は subscribe で購読する知らせ。
var Events = []string{eventUpdate, eventAwareness}

// maxTries はコアが参加を忘れていたときに、続けて参加し直す回数。
const maxTries = 3

// Edit は本文の Start から End までを Text に置き換える。位置は UTF-8 のバイト。
type Edit struct {
	Start, End int
	Text       string
}

// Screen は本文を出している画面。Note のメソッドはどれも画面のスレッドで呼び、Screen のメソッドも Post のほかは画面のスレッドで呼ばれる。
type Screen interface {
	// Post は f を画面のスレッドで動かす。どのスレッドからも呼ばれる
	Post(f func())
	// Text は画面の本文。改行は LF
	Text() string
	// Edit はほかの参加者の変更を当てる。位置は当てる前の本文のもので、前から順に並び、重ならない
	Edit(edits []Edit)
	// Update は Phase か Peers が変わったとき
	Update()
}

// Caller はコアの口。*core.Conn が満たす。
type Caller interface {
	Call(method string, params, out any) error
}

type Phase int

const (
	// Joining は参加する前か、答えを待っている間
	Joining Phase = iota
	Joined
	// Lost は接続が切れたか、参加できなかったとき。理由は Err
	Lost
)

// Peer はほかの参加者。Anchor と Head は選んでいる範囲の端で、Head がカーソル。画面の本文のバイト位置で、カーソルがなければ -1
type Peer struct {
	From         int64
	Name         string
	Color        string
	Anchor, Head int
}

type cursor struct {
	Anchor string `json:"anchor,omitempty"`
	Head   string `json:"head,omitempty"`
}

type peer struct {
	Peer
	at cursor
}

type Note struct {
	Library, ID string

	screen Screen
	conn   Caller
	phase  Phase
	err    error
	// gen は参加のたびに増やし、前の参加への答えを捨てる
	gen   int
	tries int
	from  int64

	// doc は画面の本文。nil は一度も参加していないとき
	doc *body
	// base はコアが持っているとわかっている本文
	base *body
	// past は base だった本文のハッシュ。.md に書く前にコアが落ちると、コアの本文はこのどれかに戻る
	past []uint64
	// queue は送っていない更新、sent は送って答えを待っている更新
	queue [][]byte
	sent  []byte

	held bool
	// behind は base に当てて doc にまだ当てていない更新。held の間にたまる
	behind [][]byte
	// fresh は参加の答えの状態で、まだ混ぜていないもの。waiting は混ぜる前に届いた更新
	fresh   []byte
	waiting [][]byte

	peers      []*peer
	cursor     cursor
	cursorNew  bool
	cursorBusy bool
	done       func()
	// over は抜け終えたか、抜けているところ
	over bool
}

func New(screen Screen, library, id string) *Note {
	return &Note{screen: screen, Library: library, ID: id}
}

func (n *Note) Phase() Phase { return n.phase }

func (n *Note) Err() error { return n.err }

// Unsent はコアに届いたとわかっていない変更が残っているか。
func (n *Note) Unsent() bool { return n.sent != nil || len(n.queue) > 0 }

// Join はノートの同時編集に加わる。接続し直したあとにも呼び、離れている間の変更をコアの本文に合わせて送る。
// 初めて参加できたときは画面の本文をコアのものに置き換えるので、それまでは入力を受けない。
func (n *Note) Join(conn Caller) {
	if n.over {
		return
	}
	n.gen++
	gen := n.gen
	n.conn, n.err = conn, nil
	n.fresh, n.waiting, n.peers = nil, nil, nil
	n.cursorBusy = false
	n.phase = Joining
	n.screen.Update()
	post := n.screen.Post
	go func() {
		var got struct {
			State []byte `json:"state"`
			From  int64  `json:"from"`
		}
		err := conn.Call("notes.join", n.params(nil), &got)
		post(func() {
			if gen != n.gen {
				return
			}
			if err != nil {
				n.fail(err)
				return
			}
			n.from, n.fresh = got.From, got.State
			n.settle()
		})
	}()
}

func (n *Note) params(more map[string]any) map[string]any {
	p := map[string]any{"library": n.Library, "id": n.ID}
	for k, v := range more {
		p[k] = v
	}
	return p
}

// Disconnect は接続が切れたときに呼ぶ。入力は続けられ、次の Join で送る。
func (n *Note) Disconnect() { n.fail(core.ErrLost) }

func (n *Note) fail(err error) {
	if conn := n.conn; conn != nil && !errors.Is(err, core.ErrLost) {
		params := n.params(nil)
		go conn.Call("notes.leave", params, nil)
	}
	n.gen++
	n.conn, n.err = nil, err
	n.fresh, n.waiting, n.peers = nil, nil, nil
	n.phase = Lost
	n.screen.Update()
	if done := n.done; done != nil && !errors.Is(err, core.ErrLost) {
		n.done, n.over = nil, true
		done()
		return
	}
	n.finish()
}

// Hold は、入力の変換中など画面の本文を書き換えられない間、ほかの参加者の変更と自分の変更の送信を止める。false で再開する。
func (n *Note) Hold(on bool) {
	if n.held == on {
		return
	}
	n.held = on
	if !on {
		n.Changed()
		n.settle()
	}
}

// Changed は画面の本文が変わったときに呼ぶ。
func (n *Note) Changed() {
	if n.doc == nil || n.held {
		return
	}
	n.pull()
	n.send()
}

// pull は画面の本文を doc に入れる。
func (n *Note) pull() {
	text := n.screen.Text()
	if text == n.doc.text {
		return
	}
	if fixed := validText(text); fixed != text {
		n.screen.Edit(diff(text, fixed))
		text = fixed
	}
	if u := n.doc.write(text); u != nil {
		n.queue = append(n.queue, u)
	}
}

// settle は参加の答えと届いた更新を混ぜる。
func (n *Note) settle() {
	if n.held {
		return
	}
	n.catchUp()
	if n.fresh != nil {
		state := n.fresh
		n.fresh = nil
		if err := n.rebase(state); err != nil {
			n.fail(err)
			return
		}
		n.phase = Joined
		n.cursorNew = true
	}
	if n.phase != Joined {
		return
	}
	waiting := n.waiting
	n.waiting = nil
	for _, u := range waiting {
		if !n.take(u, false) {
			return
		}
	}
	n.catchUp()
	if n.phase != Joined {
		return
	}
	n.screen.Update()
	n.send()
}

// rebase はコアの状態 state に、まだ送っていない変更を合わせる。
func (n *Note) rebase(state []byte) error {
	next, err := open(state)
	if err != nil {
		return err
	}
	if n.doc == nil {
		n.doc, n.base = next, next.fork()
		n.remember()
		n.screen.Edit(diff(n.screen.Text(), next.text))
		return nil
	}
	n.pull()
	unsent := n.Unsent()
	if n.base.akin(state) {
		edits, err := n.doc.apply(state)
		if err != nil {
			return err
		}
		if err := n.grow(state); err != nil {
			return err
		}
		n.screen.Edit(edits)
		n.queue, n.sent = nil, nil
		if unsent {
			rest, err := n.doc.since(next)
			if err != nil {
				return err
			}
			n.queue = [][]byte{rest}
		}
		return nil
	}
	// コアが本文を読み直していて Yjs の状態がつながらないので、本文どうしを合わせる
	base, ours := n.base.text, n.doc.text
	if n.sent != nil {
		// 送った更新の答えだけが届かなかったのなら、コアの本文は送った分を含むほうに近い
		if err := n.grow(n.sent); err != nil {
			return err
		}
		if distance(n.base.text, next.text) < distance(base, next.text) {
			base = n.base.text
		}
	}
	if slices.Contains(n.past, hash(next.text)) {
		base = next.text
	}
	merged := merge(base, ours, next.text)
	n.doc, n.base = next, next.fork()
	n.remember()
	n.queue, n.sent, n.cursor = nil, nil, cursor{}
	if u := n.doc.write(merged); u != nil {
		n.queue = [][]byte{u}
	}
	n.screen.Edit(diff(ours, merged))
	return nil
}

// maxPast は past に覚えておく数。
const maxPast = 4096

var seed = maphash.MakeSeed()

func hash(s string) uint64 { return maphash.String(seed, s) }

func (n *Note) remember() {
	if len(n.past) >= maxPast {
		n.past = slices.Delete(n.past, 0, maxPast/2)
	}
	n.past = append(n.past, hash(n.base.text))
}

// grow はコアに届いた更新を base に当てる。
func (n *Note) grow(update []byte) error {
	edits, err := n.base.apply(update)
	if len(edits) > 0 {
		n.remember()
	}
	return err
}

// Receive はこのノートの知らせを受け取り、受け取ったかを返す。
func (n *Note) Receive(e core.Event) bool {
	if e.Library != n.Library || e.Event != eventUpdate && e.Event != eventAwareness {
		return false
	}
	var m struct {
		ID     string          `json:"id"`
		From   *int64          `json:"from"`
		Update []byte          `json:"update"`
		Name   string          `json:"name"`
		Color  string          `json:"color"`
		State  json.RawMessage `json:"state"`
	}
	if json.Unmarshal(e.Data, &m) != nil || m.ID != n.ID {
		return false
	}
	own := n.phase == Joined && m.From != nil && *m.From == n.from
	switch {
	case n.conn == nil:
	case e.Event == eventUpdate && n.phase != Joined:
		n.waiting = append(n.waiting, m.Update)
	case e.Event == eventUpdate:
		if !n.take(m.Update, own) {
			return true
		}
		if !n.held && !own {
			n.catchUp()
			n.send()
		}
	case n.phase == Joined && m.From != nil && !own:
		n.meet(Peer{From: *m.From, Name: m.Name, Color: m.Color}, m.State)
	}
	return true
}

// take はコアが回した更新を base に当て、ほかの参加者の分なら doc に当てる列に加える。
func (n *Note) take(update []byte, own bool) bool {
	if err := n.grow(update); err != nil {
		n.again(err)
		return false
	}
	if !own {
		n.behind = append(n.behind, update)
	}
	return true
}

// catchUp は behind を doc と画面に当てる。
func (n *Note) catchUp() {
	if len(n.behind) == 0 {
		return
	}
	behind := n.behind
	n.behind = nil
	n.pull()
	for _, u := range behind {
		edits, err := n.doc.apply(u)
		if err != nil {
			n.again(err)
			return
		}
		if len(edits) > 0 {
			n.screen.Edit(edits)
		}
	}
}

// again はコアとの食い違いを直すために参加し直す。続けてうまくいかなければ諦める。
func (n *Note) again(err error) {
	if n.conn == nil {
		return
	}
	if n.tries++; n.tries > maxTries {
		n.fail(err)
		return
	}
	n.Join(n.conn)
}

// send はたまっている更新を送り、なければ動いたカーソルを送る。
func (n *Note) send() {
	if n.phase != Joined || n.held || n.sent != nil {
		return
	}
	if len(n.queue) == 0 {
		n.sendCursor()
		n.finish()
		return
	}
	update, err := ygo.MergeUpdates(n.queue)
	if err != nil {
		n.again(err)
		return
	}
	n.sent, n.queue = update, nil
	conn, gen, post := n.conn, n.gen, n.screen.Post
	go func() {
		err := conn.Call("notes.update", n.params(map[string]any{"update": update}), nil)
		post(func() {
			switch {
			case gen != n.gen:
			case err == nil:
				n.sent, n.tries = nil, 0
				if err := n.grow(update); err != nil {
					n.again(err)
					return
				}
				n.send()
			case errors.Is(err, core.ErrLost):
				n.fail(err)
			default:
				n.again(err)
			}
		})
	}()
}

// Flush は残っている変更を、届くまで待って送る。アプリを終えるときに呼ぶ。
func (n *Note) Flush() error {
	if n.doc == nil {
		return nil
	}
	n.held = false
	n.pull()
	if !n.Unsent() {
		return nil
	}
	if n.phase != Joined {
		return core.ErrLost
	}
	rest := n.queue
	if n.sent != nil {
		rest = append([][]byte{n.sent}, rest...)
	}
	update, err := ygo.MergeUpdates(rest)
	if err != nil {
		return err
	}
	return n.conn.Call("notes.update", n.params(map[string]any{"update": update}), nil)
}

// Leave は画面を閉じるときに呼ぶ。残っている変更を送ってから抜け、終わったら done を呼ぶ。
// 切れていれば次の Join のあとに抜けるので、done が呼ばれるまで Note を持っておく。
// コアに断られて送れないときも done を呼び、Unsent が true のまま残る。
func (n *Note) Leave(done func()) {
	n.held = false
	text := ""
	if n.doc != nil {
		n.pull()
		text = n.doc.text
	}
	n.screen = &closed{post: n.screen.Post, text: text}
	n.cursor, n.cursorNew = cursor{}, false
	n.done = done
	n.settle()
	n.finish()
}

// finish は送り終えていれば抜ける。参加やカーソルの答えを待っている間は、抜けたあとに届かないように待つ。
func (n *Note) finish() {
	if n.done == nil || n.Unsent() || n.conn != nil && (n.phase != Joined || n.cursorBusy) {
		return
	}
	done := n.done
	n.done = nil
	n.gen++
	conn, post := n.conn, n.screen.Post
	n.conn, n.phase, n.over = nil, Lost, true
	if conn == nil {
		done()
		return
	}
	go func() {
		_ = conn.Call("notes.leave", n.params(nil), nil)
		post(done)
	}()
}

// closed は画面を閉じたあとの本文。
type closed struct {
	post func(func())
	text string
}

func (c *closed) Post(f func()) { c.post(f) }
func (c *closed) Text() string  { return c.text }
func (c *closed) Edit(es []Edit) {
	c.text = applied(c.text, es)
}
func (c *closed) Update() {}

// SetCursor は自分のカーソルをほかの参加者に知らせる。位置は画面の本文のバイトで、anchor は選び始めた端。head が負ならカーソルを消す。
func (n *Note) SetCursor(anchor, head int) {
	if n.doc == nil || n.held {
		return
	}
	n.pull()
	at := cursor{}
	if head >= 0 {
		at = cursor{Anchor: n.doc.pin(anchor), Head: n.doc.pin(head)}
	}
	if at == n.cursor {
		return
	}
	n.cursor = at
	if len(n.peers) > 0 {
		n.cursorNew = true
	}
	n.send()
}

func (n *Note) sendCursor() {
	if !n.cursorNew || n.cursorBusy || n.done != nil {
		return
	}
	n.cursorNew, n.cursorBusy = false, true
	conn, gen, post, at := n.conn, n.gen, n.screen.Post, n.cursor
	go func() {
		_ = conn.Call("notes.awareness", n.params(map[string]any{"state": at}), nil)
		post(func() {
			if gen == n.gen {
				n.cursorBusy = false
				n.send()
			}
		})
	}()
}

// meet はほかの参加者のカーソルを覚える。初めて見る相手には自分のカーソルを知らせる。
func (n *Note) meet(p Peer, state json.RawMessage) {
	i := slices.IndexFunc(n.peers, func(o *peer) bool { return o.From == p.From })
	if len(state) == 0 || string(state) == "null" {
		if i >= 0 {
			n.peers = slices.Delete(n.peers, i, i+1)
			n.screen.Update()
		}
		return
	}
	if i < 0 {
		i = len(n.peers)
		n.peers = append(n.peers, &peer{})
		n.cursorNew = true
	}
	got := &peer{Peer: p}
	_ = json.Unmarshal(state, &got.at)
	n.peers[i] = got
	n.screen.Update()
	n.send()
}

// Peers はほかの参加者。
func (n *Note) Peers() []Peer {
	out := make([]Peer, len(n.peers))
	for i, p := range n.peers {
		out[i] = p.Peer
		out[i].Anchor, out[i].Head = n.doc.find(p.at.Anchor), n.doc.find(p.at.Head)
	}
	return out
}

func encode(b []byte) string { return base64.StdEncoding.EncodeToString(b) }
