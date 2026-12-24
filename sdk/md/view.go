package md

import (
	"strings"

	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"
)

// View は Markdown を読む形で出す。o には数式と図の出し方を書き足すので、使い回さない。
func (st *Set) View(text func() string, o *markdown.Options) *markdown.ViewElement {
	o.Extensions = parser.Default | Syntax
	o.InlineMath = st.inlineMath
	o.Math = func(tex string) { st.figure(figureMath, func() string { return strings.TrimSpace(tex) }, false) }
	o.CodeBlock = func(b *markdown.CodeBlockView) {
		if kind := figureOf(b.Language); kind != figureNone {
			st.figure(kind, func() string { return strings.TrimSpace(b.Code()) }, false)
		} else {
			markdown.DefaultCodeBlock(b)
		}
	}
	return markdown.View(func() string { return st.shown(text()) }, o)
}
