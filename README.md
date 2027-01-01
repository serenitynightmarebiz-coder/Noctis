# Noctis 0.1.0

Noctis is a small systems language that puts two styles in one file. Beginners write
untyped, garbage-collected code:

```noctis
main {
    greet("Night")
}

greet(name) {
    print("hi", name)
}
```

Experts add types, effect lists, failure sets, and ownership checks to the same file:

```noctis
needs Console

fn greet(name: str) -> void needs Console {
    let msg: str = "hi " + name
    std.io.print(mut msg)
}
```

The two styles call each other. A plain function has lenient checks; a function marked `fn`
must declare the effects and failures it uses.

The language is based on the goals of Blood. It is not source-compatible with Blood, and Blood
compatibility is not tested in this tree (Blood and rustc are not installed on the build machine).
Noctis 0.1 compiles through C and gcc. On machines with clang or llc it uses an experimental
typed-IR LLVM path for a subset (scalars, text, printing, lists). A separate backend writes
WebAssembly for the browser playground.

This repository holds a working 0.1 compiler, command line tools, examples, measured benchmarks,
and a website with a live WebAssembly playground. License: MIT.

- Live site: https://noctis-v0nys3.freebuff.site
- Download: https://github.com/serenitynightmarebiz-coder/Noctis/releases/tag/v0.1.0 (`noctis-0.1.0.tar.gz` and `noctis-0.1.0.zip`)
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md) and [good-first-issues.md](good-first-issues.md)

## Quick start

You need Node 20 or newer (tested on Node 24) and gcc.

```sh
npm install
npm run build:compiler
node compiler/dist/noctis.mjs run examples/hello.noct      # hi Night
node compiler/dist/noctis.mjs run examples/greet.noct      # hi Night (expert style)
node compiler/dist/noctis.mjs run examples/classes.noct
node compiler/dist/noctis.mjs run examples/fib.noct

# or put `noctis` on your PATH
npm link
noctis new myapp
cd myapp
noctis run main.noct
noctis test
```

Setup and test commands:

```sh
npm test                       # build compiler, then 58 tests (last run without clang: 55 pass, 3 skipped; with clang: 58 pass, 0 fail)
node benchmarks/run.mjs        # rebuild and measure fib, sum, sieve (writes benchmarks/results.json)
```

The npm package is not published. Use the checkout, the release download, or `npm link`.

### Install script

`scripts/install.sh` copies or clones the source, builds the compiler, and puts
a `noctis` command in `$HOME/.local/bin` (override with `NOCTIS_HOME` and
`NOCTIS_BIN_DIR`). It needs Node 20 or newer, npm, gcc, git, and tar.

```sh
./scripts/install.sh                 # install from this checkout
./scripts/install.sh <git-url>        # clone that URL, then install
```

The public repository URL is not set yet, so the one-liner today runs from a
checkout or takes a folder or git URL as the argument:

```sh
bash path/to/noctis/scripts/install.sh path/to/noctis
export PATH="$HOME/.local/bin:$PATH"
noctis --version
```

It was tested from a fresh home folder in `/tmp` on this machine. See
`CONTRIBUTING.md` for the browser library notes used to run the site tests.

## Feature matrix

| Area | State |
|---|---|
| Plain and typed styles in one file | Works; `examples/greet.noct` |
| Types `i64`, `f64`, `bool`, `str`, `cstr`, `void`, `[T]`, structs, classes, enums | Works |
| Classes: single inheritance, virtual methods, constructors | Works; `examples/classes.noct` |
| Operators on structs and classes: binary operators with one operand, e.g. `Vec2 + Vec2` | Works; `examples/operators.noct` |
| Properties: `property name: T { get { ... } set(v) { ... } }`, read and assign | Works; `examples/properties.noct` |
| Lists and text: `len`, `push`, `pop`, index, `+` | Works; `examples/lists.noct` |
| Control flow: `if`, `while`, `for a..b`, `break`, `continue`, `return`, `fail` | Works |
| Effects: `Console`, `FileSystem`, `Env`, `Clock`, `Random` | Checked on `fn`; `needs` added by `noctis fix` |
| `fails` sets and `move`/`const` checks | Checked; a `fail` stops the program (no error values yet) |
| Memory | Managed heap with a conservative mark-sweep collector; no manual control yet |
| Built-ins | `print`/`println`, `len`, `str`, `int`, `float`, `assert`, `input`, `std.io`, `std.fs`, `std.cli`, `std.env`, `std.time`, `std.random`, `std.math`, `std.json` (flat object lookup), `std.regex` (POSIX ERE), `std.http`, `std.mem` |
| C interop | `extern "C"` calls (`examples/ffi.noct`), `export` (`examples/export.noct`), `--link`; C only, C++ untested |
| CLI | `new`, `check`, `test`, `build` (`--emit c\|llvm\|ir`, `--target c\|wasm\|llvm`, `--opt 0-3`, `--lto off\|thin`), `run` (binary cache in `.noctis/run-cache/`), `fmt`, `lint`, `fix`, `doc`, `explain`, `guide`, REPL, `migrate` (feature report; `--to 0.1\|0.2` rewrites) |
| Editions | Works: `edition 0.1` or `edition 0.2` directive; E170 for future editions; W010 deprecation warning; stability programs in `compiler/test/stability/` |
| Migration | Works between editions 0.1 and 0.2: report features; `--to 0.1` lowers properties and operators; `--to 0.2` rewrites `fail "text"` to a named failure (marked unsure); backup, then `check` and `test`; warns the result may differ |
| Typed IR and LLVM path | Experimental: typed IR and LLVM IR for scalars, text, `print`/`println`, `len`, joins and lists; inline IR text/list ops, `alwaysinline` same-module helpers, bounds checks removed for proven loops; clang `-O3` default, `--opt 2\|3`, `--lto thin`; `--emit ir`, `--emit llvm`, `--target c\|llvm`; CI `llvm-check.yml`; other features give E160 and fall back to C |
| Incremental check and selective tests | Works; caches in `.noctis/` |
| WebAssembly backend and playground | Works for a subset; see the Playground docs page |
| Benchmarks | Measured against C, the LLVM path (`-O2`, `-O3`, `-O3` + ThinLTO) and Blood 0.0.30 on three ported Blood tasks (`benchmarks/RESULTS.md`); Rust is not measured (no rustc); losses are listed in `docs/limits.md` |
| Website | Astryx + Vite; home, docs with URLs, playground, install, benchmarks, roadmap |
| Not in 0.1 | Interfaces with default methods, generics, maps, a JSON DOM parser, compiled regex handles, dates, SQLite, game helpers, contracts/proofs, debugger, profiler, LSP, packages, mobile targets, agents/MCP, `debug`/`profile`/`tune`/`bind`/`lsp` commands |

## Documentation

- [`docs/tour.md`](docs/tour.md): every feature that works in 0.1.0, with a tested example each.
- [`docs/cli.md`](docs/cli.md): every command and flag, with real output.
- [`docs/limits.md`](docs/limits.md): what 0.1.0 does not do yet, and the plan for later versions.
- [`docs/spec.md`](docs/spec.md): the language rules.
- [`docs/architecture.md`](docs/architecture.md): the compiler, backends and caches.
- [`docs/roadmap.md`](docs/roadmap.md): working, partial and planned features.
- [`docs/blood-review.md`](docs/blood-review.md): what Blood does for speed (source citations), what Noctis copied, and measured comparisons.

`docs/roadmap.md` and the site Roadmap page list the full working, partial, and planned sets.
`docs/spec.md` holds the language rules; `docs/architecture.md` explains the compiler and caches.

## Command line

```text
noctis new <name> [--template cli|game|web]
noctis check [files] [--json] [--lint] [--no-cache]
noctis test [files] [--json] [--force] [--no-cache]
noctis build <file> [-o out] [--emit c|llvm|ir] [--target c|wasm|llvm] [--opt 0-3] [--lto off|thin] [--lib] [--link file.c]
noctis run <file> [-- args...]        # cached under .noctis/run-cache/
noctis fmt [files] [--check]
noctis lint [files]
noctis fix [files]
noctis doc [files]
noctis explain <code>
noctis guide
noctis migrate [file] [--to 0.1|0.2]
noctis                      # REPL
```

Errors print as `file:line:col: error CODE: message` with a `help:` line when a fix is known.
`--json` returns the same fields as a JSON object. `noctis explain <code>` prints an explanation
and example for each diagnostic code (E000 to W001).

## Measured results

Measured on 2027-01-01 with Node v24.22.1 and gcc 13.3.0, x86 Linux, no rustc installed.
Wall-clock milliseconds per whole process; one warm-up run is not counted. Full method and raw
timings are in `benchmarks/RESULTS.md` and `benchmarks/results.json`.

LLVM (`--target llvm`, clang 18.1.3, `--opt 3` default) vs the C backend (`--target c`, gcc 13.3.0, `--opt 2` default), 10 runs, external wall clock, best / median ms:

| Benchmark | LLVM -O3 | LLVM -O3 + ThinLTO | C -O2 | LLVM -O3 / C -O2 (min / median) | Output |
|---|---|---|---|---|---|
| fib | 11.48 / 14.62 | 11.32 / 15.24 | 10.22 / 11.74 | 1.12x / 1.25x (LLVM slower) | `832040` |
| sum | 71.69 / 77.3 | 72.78 / 80.19 | 67.34 / 70.3 | 1.06x / 1.10x (LLVM slower) | `3749999775000003` |
| sieve | 11.29 / 13.43 | 12.88 / 15.76 | 14.76 / 16.56 | 0.76x / 0.81x (LLVM faster) | `78498` |
| sieve_prealloc | 25.81 / 27.86 | 31.81 / 43.94 | 37.68 / 44.42 | 0.68x / 0.63x (LLVM faster) | `78498` |

Full table with `-O2` and C `-O3`, the older C-backend vs hand-written C table, and the ported Blood task comparison (JSON filter, regex search, float parser) are in `benchmarks/RESULTS.md`. Blood 0.0.30 is faster on all three ported tasks (roughly 114x on JSON, 9x on regex, 7x on float); the reasons and ratios are in `docs/limits.md`, and the Blood source review with file and line citations is in `docs/blood-review.md`.

Noctis C builds use gcc `-O2` by default and LLVM builds use clang `-O3` by default; `--opt 0-3` overrides both. `noctis run` keeps built binaries in `.noctis/run-cache/`, keyed by source content, flags, and compiler version; on this VM hello went from 516.8 / 584.0 ms cold to 311.8 / 325.9 ms cached (min / median).

Incremental check and selective tests were timed once in `examples/project` on the same machine:

| Action | Measured |
|---|---|
| First `noctis check` | 11.2 ms |
| Cached `noctis check` | 1.1 ms |
| First `noctis test` (3 tests, includes binary build) | 253 ms (198 ms build) |
| Second `noctis test` (no changes) | 12 ms, all 3 skipped |
| `noctis test` after changing `square` only | 2 tests ran, 1 skipped; 254.8 ms total (219 ms rebuild) |

These are single measurements on a development machine, not a specification. Repeat
`node benchmarks/run.mjs` on your hardware before you rely on the numbers.

## Website

The site in `site/` uses `@astryxdesign/core`, Vite, and React. It has a home page, docs pages at
`/docs/<slug>` (browser back and forward work), a playground that compiles Noctis to WebAssembly
in the browser, install steps, the measured benchmarks, and the roadmap. The theme is dark navy
with an amber accent and no gradients.

```sh
cd site
npm install
npm run build                  # tsc -b && vite build
npm run dev                    # http://localhost:3000
npx astryx theme build src/theme.ts
npx astryx doctor --built dist # 15 pass, 1 warn (TypeScript 7 note), 0 fail
npm test                       # Playwright site tests
```

The site tests in `site/tests/site.spec.ts` need a Chromium that can start:
`npx playwright install --with-deps chromium`. The build machine had no root access and no
browser libraries, so Chromium and local copies of the needed Debian libraries and fonts were
put in `/tmp` and Playwright ran with `LD_LIBRARY_PATH` and `FONTCONFIG_FILE`. With that setup
the spec passed 6 of 6 tests against the dev server on this machine. To rerun on your machine,
use a desktop Linux, macOS, or Windows browser with `npx playwright test` in `site/`.

Production is deployed from `freebuff-site.json`, which serves `site/worker.mjs` and the built
`site/dist` folder as a single-page app. The production URL is
https://noctis-v0nys3.freebuff.site. The preview URL is
https://noctis-v0nys3-preview.freebuff.site.

## Layout

```text
compiler/src/       TypeScript compiler, CLI, runtime C, C and WASM backends
compiler/test/      Node test suite
examples/           Runnable programs, C interop, and the incremental project demo
benchmarks/         Scripts, sources (Noctis, C, Rust), results.json, RESULTS.md
docs/               spec.md, architecture.md, roadmap.md, tour.md, cli.md, limits.md
skills/noctis/      Agent skill file for Noctis
site/               Astryx + Vite website and its Playwright spec
scripts/            Compiler build, WASM smoke test, install.sh
```

## Limits and rough edges

- 0.1 checks many things but lacks the larger design: no interfaces, generics, error values,
  manual memory control, contracts, or standard library batteries beyond the list above.
- The collector is conservative over the C stack and is used by the C backend; builds use
  gcc `-O2` by default.
- The WebAssembly backend is a separate code path and supports a subset (`print`, numbers, bools,
  text values, control flow, calls). Classes, structs, lists, and text joins are not in it.
- The LLVM path covers scalars, text and lists only; structs, classes, enums, methods, `assert`,
  `fail`, `std.*` calls, `float`/`int` parsing, and the rest give E160. Its runtime shim holds only
  failure exits and `main`; heap memory uses malloc and does not free. Bounds checks are removed
  only for proven loops   (no general hoisting). The GC options apply to C builds only. See `docs/blood-review.md` for
  what was copied from Blood and why.
- Speed vs Blood: on three ported Blood tasks Noctis loses by about 114x (JSON filter), 9x
  (regex search) and 7x (float parser), mostly for missing library and backend features. On our
  four tasks LLVM loses to C on fib and sum, and wins on sieve and sieve_prealloc; details in
  `docs/limits.md`.
- Rust benchmarks do not run without rustc. Blood compatibility and C++ linking are not tested.
- `fmt` only trims whitespace; the REPL does not keep variables between lines.
- `migrate` lowers properties and operators down to edition 0.1 and rewrites string `fail` up
  to edition 0.2. It does not lower generics (not in the language) or `for x in list`, leaves
  dynamic `fail` messages as they are and lists them, and marks each derived failure name unsure.
- `debug`, `profile`, `tune`, `bind`, and `lsp` print that they are not implemented and exit 2.
- Only Linux was tested. macOS and Windows are not tested.
- The npm package is not published, and no public repository URL is set in the project files.
  The install script takes a folder or git URL as its argument until a public URL exists.

See [`docs/limits.md`](docs/limits.md) for the complete list.
