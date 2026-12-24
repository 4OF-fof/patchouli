# サードパーティ

Voile の実行ファイルに入っている、ほかの作者の部品とライセンス。版は `go.mod` と [sdk/md/figure/js/package.json](../../sdk/md/figure/js/package.json) にある。部品を足したり外したりしたら、この表も直す。

配布物には `scripts/licenses.ts` が集めた全文を `LICENSES-Voile.txt` として入れる。Go のモジュールは自動で集まる。`sdk/md/figure/` の部品やアイコンのようにファイルで入れているものは `voileAssets` に書き足す。

## 数式と図

`sdk/md/figure/js/` で束ね、`sdk/md/figure/*.min.js` として入れている。

| 部品 | ライセンス | 著作権 |
| --- | --- | --- |
| [MathJax](https://github.com/mathjax/MathJax-src)（`mathjax-full`） | Apache-2.0（[全文](../../sdk/md/figure/math.LICENSE)） | Copyright (c) 2009-2022 The MathJax Consortium |
| [mhchemParser](https://github.com/mhchem/mhchemParser) | Apache-2.0（[全文](../../sdk/md/figure/math.LICENSE)） | Copyright (c) 2015-2023 Martin Hensel |
| [pele](https://www.npmjs.com/package/pele) | MIT（[全文](../../sdk/md/figure/diagram.LICENSE)） | Copyright (c) 2026 kepano |

## Go のモジュール

| 部品 | ライセンス | 著作権 |
| --- | --- | --- |
| [Go](https://go.dev/) の標準ライブラリ | BSD-3-Clause | Copyright 2009 The Go Authors |
| [github.com/egoist/mygo](https://github.com/egoist/mygo) | MIT | Copyright (c) 2026 MyGo contributors |
| [github.com/Deln0r/ygo](https://github.com/Deln0r/ygo) | MIT | Copyright (c) 2026 Ivan Chechin (Deln0r) and ygo contributors |
| [github.com/dop251/goja](https://github.com/dop251/goja) | MIT | Copyright (c) 2016 Dmitry Panov、Copyright (c) 2012 Robert Krimen |
| goja の `ftoa` | Lucent の許諾文（`LICENSE_LUCENE`） | Copyright (C) 1998, 1999 by Lucent Technologies |
| goja の `ftoa/internal/fast` | BSD-3-Clause（`LICENSE_V8`） | Copyright 2014, the V8 project authors |
| [github.com/dlclark/regexp2](https://github.com/dlclark/regexp2) | MIT | Copyright (c) Doug Clark、Copyright (c) Microsoft Corporation |
| [github.com/go-sourcemap/sourcemap](https://github.com/go-sourcemap/sourcemap) | BSD-2-Clause | Copyright (c) 2016 The github.com/go-sourcemap/sourcemap Contributors |
| [github.com/google/pprof](https://github.com/google/pprof) | Apache-2.0 | Copyright 2014 Google Inc. |
| [github.com/ebitengine/purego](https://github.com/ebitengine/purego) | Apache-2.0 | 2022 The Ebitengine Authors |
| [github.com/go-text/typesetting](https://github.com/go-text/typesetting) | Unlicense または BSD-3-Clause | Copyright 2021 The go-text authors |
| [golang.org/x/image](https://pkg.go.dev/golang.org/x/image)・[net](https://pkg.go.dev/golang.org/x/net)・[sys](https://pkg.go.dev/golang.org/x/sys)・[text](https://pkg.go.dev/golang.org/x/text) | BSD-3-Clause | Copyright 2009 The Go Authors |
| `golang.org/x/net/publicsuffix` の [Public Suffix List](https://publicsuffix.org/) | MPL-2.0 | Mozilla Foundation と Public Suffix List の貢献者 |

## アイコン

| 部品 | ライセンス | 著作権 |
| --- | --- | --- |
| [Lucide](https://lucide.dev/)（`theme.go` のアイコンの一部） | ISC（[全文](icons.LICENSE)） | Copyright (c) 2026 Lucide Icons and Contributors |
| [Feather](https://feathericons.com/)（Lucide の元になったアイコン） | MIT（[全文](icons.LICENSE)） | Copyright (c) 2013-present Cole Bemis |
