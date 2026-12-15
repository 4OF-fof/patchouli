// Package figure は数式と図を SVG にする。描くのは js/ の JavaScript を束ねたもので、js/ を変えたら js/ で pnpm build を実行する。
package figure

import (
	_ "embed"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/dop251/goja"
)

//go:embed math.min.js
var mathJS string

//go:embed diagram.min.js
var diagramJS string

// maxDepth は呼び出しの深さの上限。これを越える式や図は誤りにする。
const maxDepth = 5000

// Figure は描いたもの。Height は基準線から上、Depth は下。
type Figure struct {
	SVG                  string
	Width, Height, Depth float32
}

// engine は JavaScript の部品 1 つ。最初に使うときに読み込む。
type engine struct {
	name, src string

	mu   sync.Mutex
	vm   *goja.Runtime
	draw goja.Callable
}

var (
	math    = &engine{name: "math.min.js", src: mathJS}
	diagram = &engine{name: "diagram.min.js", src: diagramJS}
)

// Math は TeX の数式を描く。大きさは、まわりの文字の大きさを 1 とした割合。
func Math(tex string, display bool, limit time.Duration) (Figure, error) {
	return math.run(limit, tex, display)
}

// Diagram は mermaid の図を描く。大きさは DIP。
func Diagram(source string, limit time.Duration) (Figure, error) {
	return diagram.run(limit, source)
}

func (e *engine) load() error {
	if e.vm != nil {
		return nil
	}
	p, err := goja.Compile(e.name, e.src, false)
	if err != nil {
		return err
	}
	vm := goja.New()
	vm.SetMaxCallStackSize(maxDepth)
	if _, err := vm.RunProgram(p); err != nil {
		return err
	}
	draw, ok := goja.AssertFunction(vm.Get("draw"))
	if !ok {
		return errors.New(e.name + " に draw がない")
	}
	e.vm, e.draw = vm, draw
	return nil
}

func (e *engine) run(limit time.Duration, args ...any) (f Figure, err error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := e.load(); err != nil {
		return f, err
	}
	// 途中で止めたものは内側の状態が壊れているので、次に使うときに読み込み直す
	broken := true
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("%v", r)
		}
		if broken {
			e.vm, e.draw = nil, nil
		}
	}()
	in := make([]goja.Value, len(args))
	for i, a := range args {
		in[i] = e.vm.ToValue(a)
	}
	vm := e.vm
	timer := time.AfterFunc(limit, func() { vm.Interrupt("タイムアウトしました") })
	out, err := e.draw(goja.Undefined(), in...)
	onTime := timer.Stop()
	var thrown *goja.Exception
	var stopped *goja.InterruptedError
	var deep *goja.StackOverflowError
	switch {
	case err == nil:
	case errors.As(err, &stopped):
		return f, fmt.Errorf("%v", stopped.Value())
	case errors.As(err, &deep):
		return f, errors.New("入れ子が深すぎます")
	case errors.As(err, &thrown):
		broken = !onTime
		if o, ok := thrown.Value().(*goja.Object); ok {
			if m := o.Get("message"); m != nil {
				return f, errors.New(m.String())
			}
		}
		return f, errors.New(thrown.Value().String())
	default:
		return f, err
	}
	broken = !onTime
	o := out.ToObject(vm)
	num := func(name string) float32 { return float32(o.Get(name).ToFloat()) }
	return Figure{SVG: o.Get("svg").String(), Width: num("width"), Height: num("height"), Depth: num("depth")}, nil
}
