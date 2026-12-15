package note

import (
	"encoding/base64"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/Deln0r/ygo"
)

// textName は Y.Text の名前。コアも同じ名前で持つ。
const textName = "body"

// remote は、届いた更新を当てる変更に付ける印。
const remote = "remote"

// body は Yjs で持つ本文。text はいつも Y.Text と同じ中身。
type body struct {
	doc   *ygo.Doc
	y     *ygo.Text
	text  string
	edits []Edit
	out   []byte
}

// open は state から本文を作る。nil なら空の本文。
func open(state []byte) (*body, error) {
	b := &body{doc: ygo.NewDoc()}
	b.y = ygo.NewText(b.doc, textName)
	b.y.Observe(func(e *ygo.TextEvent) { b.edits = editsOf(b.text, e.Delta) })
	b.doc.OnUpdate(func(u []byte, origin any) {
		if origin != remote {
			b.out = append([]byte(nil), u...)
		}
	})
	if state == nil {
		return b, nil
	}
	if _, err := b.apply(state); err != nil {
		return nil, err
	}
	return b, nil
}

func (b *body) state() []byte { return ygo.EncodeStateAsUpdate(b.doc) }

func (b *body) fork() *body {
	f, err := open(b.state())
	if err != nil {
		panic(err)
	}
	return f
}

// apply は届いた更新を当て、text への編集を返す。
func (b *body) apply(update []byte) ([]Edit, error) {
	b.edits = nil
	if err := ygo.ApplyUpdateWithOrigin(b.doc, update, remote); err != nil {
		return nil, err
	}
	edits := b.edits
	if len(edits) == 0 {
		return nil, nil
	}
	old := b.text
	b.text = b.y.String()
	// 前の更新を待っていた分もまとめて当たると、知らせが何度かに分かれる
	if applied(old, edits) != b.text {
		edits = diff(old, b.text)
	}
	return edits, nil
}

// write は本文を text にし、その更新を返す。変わらなければ nil。
func (b *body) write(text string) []byte {
	edits := diff(b.text, text)
	if len(edits) == 0 {
		return nil
	}
	b.out = nil
	tx := b.doc.WriteTxn()
	at, last := 0, 0
	for _, e := range edits {
		at += units(b.text[last:e.Start])
		last = e.End
		if n := units(b.text[e.Start:e.End]); n > 0 {
			if err := b.y.Delete(tx, uint64(at), uint64(n)); err != nil {
				panic(err)
			}
		}
		if e.Text != "" {
			if err := b.y.Insert(tx, uint64(at), e.Text); err != nil {
				panic(err)
			}
			at += units(e.Text)
		}
	}
	tx.Commit()
	b.text = text
	return b.out
}

// since は o が持っていない変更。
func (b *body) since(o *body) ([]byte, error) {
	return ygo.EncodeDiff(b.doc, ygo.EncodeStateVector(o.doc))
}

// akin は state が同じ Y.Doc から続いているか。コアは本文を読むたびに新しい Y.Doc を作るので、共通の書き手がいなければ別のもの。
func (b *body) akin(state []byte) bool {
	ours, err := ygo.ParseUpdateMeta(b.state())
	if err != nil {
		return false
	}
	theirs, err := ygo.ParseUpdateMeta(state)
	if err != nil {
		return false
	}
	for c := range ours.To {
		if _, ok := theirs.To[c]; ok {
			return true
		}
	}
	return false
}

// pin はバイト位置 at を、ほかの参加者が書き換えてもずれない印にする。
func (b *body) pin(at int) string {
	at = max(0, min(at, len(b.text)))
	p, err := ygo.CreateRelativePositionFromTypeIndex(b.y, uint64(units(b.text[:at])), 0)
	if err != nil {
		return ""
	}
	raw, err := ygo.EncodeRelativePosition(p)
	if err != nil {
		return ""
	}
	return encode(raw)
}

// find は pin の印の今のバイト位置。わからなければ -1。
func (b *body) find(pin string) int {
	raw, err := base64.StdEncoding.DecodeString(pin)
	if err != nil || len(raw) == 0 {
		return -1
	}
	p, err := ygo.DecodeRelativePosition(raw)
	if err != nil {
		return -1
	}
	at, ok := ygo.CreateAbsolutePositionFromRelativePosition(b.doc, p)
	if !ok {
		return -1
	}
	return skip(b.text, 0, int(at.Index))
}

// merge は base から分かれた ours と theirs の変更を合わせる。
func merge(base, ours, theirs string) string {
	switch {
	case ours == base || ours == theirs:
		return theirs
	case theirs == base:
		return ours
	}
	mine, _ := open(nil)
	mine.write(base)
	other := mine.fork()
	mine.write(ours)
	other.write(theirs)
	if _, err := mine.apply(other.state()); err != nil {
		return ours
	}
	return mine.text
}

// units は s の UTF-16 の長さ。Yjs は位置を UTF-16 で数える。
func units(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

// skip は s のバイト位置 at から UTF-16 で n 進んだバイト位置。
func skip(s string, at, n int) int {
	for n > 0 && at < len(s) {
		r, size := utf8.DecodeRuneInString(s[at:])
		n -= utf16.RuneLen(r)
		at += size
	}
	return at
}

// editsOf は Yjs の差分を、変わる前の本文 text への編集に直す。
func editsOf(text string, delta []ygo.DeltaOp) []Edit {
	var out []Edit
	at := 0
	add := func(end int, ins string) {
		if n := len(out); n > 0 && out[n-1].End == at {
			out[n-1].End = end
			out[n-1].Text += ins
		} else {
			out = append(out, Edit{at, end, ins})
		}
		at = end
	}
	for _, d := range delta {
		switch {
		case d.Retain > 0:
			at = skip(text, at, int(d.Retain))
		case d.Delete > 0:
			add(skip(text, at, int(d.Delete)), "")
		default:
			add(at, d.Insert)
		}
	}
	return out
}

func validText(s string) string {
	return strings.ReplaceAll(strings.ToValidUTF8(s, "�"), "\r\n", "\n")
}

func applied(text string, edits []Edit) string {
	var sb strings.Builder
	at := 0
	for _, e := range edits {
		sb.WriteString(text[at:e.Start])
		sb.WriteString(e.Text)
		at = e.End
	}
	sb.WriteString(text[at:])
	return sb.String()
}
