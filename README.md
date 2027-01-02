<div align="center">

<img src="docs/assets/logo.svg" alt="Noctis" width="160">

**A small language that is easy to start and fast to run.**

[Website](https://noctis-v0nys3.freebuff.site) · [Get started](#get-started) · [Learn Noctis](docs/learn.md) · [Tour](docs/tour.md) · [CLI](docs/cli.md) · [Limits](docs/limits.md)

</div>

> [!WARNING]
> **Noctis is 0.2.0 and still growing. Features change between 0.x releases, and each change comes with a `noctis migrate` path.**
> The default C backend is the stable path. The LLVM path is experimental and covers a subset.

Noctis is a general-purpose programming language. It compiles to native code and WebAssembly. It mixes two styles in one file: short, plain code for beginners, and typed code with effects and checks for experts.

- **Two styles, one file.** Beginners write `main { greet("Night") }`. Experts add types, `needs`, `fails` and `move` checks to the same file.
- **Fast by default.** The compiler builds native binaries through C (gcc) and has an experimental LLVM path. Measured on our four tasks, it runs at about C speed. On three tasks ported from Blood, the C backend is now faster than Blood 0.0.30.
- **Plain errors.** Each error has a code, a line, a column, and a fix when one is known. `noctis explain E010` explains any code. `noctis fix` repairs safe mistakes.
- **Built-in tools.** `check`, `test`, `build`, `run`, `fmt`, `lint`, `fix`, `doc`, `guide`, `migrate`, and a WebAssembly playground. `check` and `test` keep caches and skip work that did not change.
- **Memory, three ways.** A built-in mark-sweep collector handles memory by default. Experts can pick an allocator with `settings gc` (`frame`, `pool`, `custom`, `c`) or manage raw buffers by hand with `alloc`, `free`, `defer free` and `unchecked`. A stress mode (`NOCTIS_GC_STRESS=1`) and stats (`NOCTIS_GC_STATS=1`) help find lifetime bugs.
- **Plain diagnostics for tools.** Errors print in a fixed format and as JSON with `--json`. `noctis doc` writes a map of a codebase for people and AI agents.
- **MIT license.** Free to use, change and share.

## Get started

You need Node 20 or newer (tested on Node 24) and gcc.

```sh
npm install
npm run build:compiler
node compiler/dist/noctis.mjs run examples/hello.noct      # hi Night
node compiler/dist/noctis.mjs run examples/greet.noct      # hi Night (expert style)

# or put `noctis` on your PATH
npm link
noctis new myapp
cd myapp
noctis run main.noct
noctis test
```

Download a release from [Releases](https://github.com/serenitynightmarebiz-coder/Noctis/releases/tag/v0.2.0) (`noctis-0.2.0.tar.gz` or `.zip`), or run `./scripts/install.sh` to install from this checkout. The install script needs Node 20+, npm, gcc, git and tar, and puts `noctis` in `$HOME/.local/bin`.

```sh
npm test                       # build the compiler, then run the test suite
node benchmarks/run.mjs        # rebuild and measure fib, sum, sieve (writes benchmarks/results.json)
```

| Platform | State |
|---|---|
| Linux x86-64 | Tested (Node 24, gcc 13, clang 18 for the LLVM path) |
| macOS | Not tested |
| Windows | Not tested |
| Browser playground | Works for a subset (WebAssembly) |

## Examples

### Plain style

```noctis
main {
    greet("Night")
}

greet(name) {
    print("hi", name)
}
```

### Expert style

```noctis
needs Console

fn greet(name: str) -> void needs Console {
    let msg: str = "hi " + name
    std.io.print(mut msg)
}
```

### A class

```noctis
class Counter {
    let n: i64 = 0

    fn bump() -> i64 {
        self.n = self.n + 1
        return self.n
    }
}

main {
    let c = Counter()
    print(c.bump())
    print(c.bump())
}
```

### Text, JSON and regex

```noctis
main {
    let text = std.fs.read("data.json")
    for k in std.json.keys(text) {
        print(k, std.json.get_i64(text, k))
    }
    if std.regex.is_match("^item [0-9]+ z$", "item 12 z") {
        print("match")
    }
}
```

More runnable programs are in [`examples/`](examples/) and in the [tour](docs/tour.md).

## Batteries included

| Area | What works today |
|---|---|
| Types | `i64`, `f64`, `bool`, `str`, `cstr`, `void`, `[T]`, structs, classes, enums |
| OOP | Single inheritance, virtual methods, constructors, operator overloading, properties |
| Control flow | `if`, `while`, `for a..b`, `for x in list`, `break`, `continue`, `return`, `fail` |
| Effects | `Console`, `FileSystem`, `Env`, `Clock`, `Random`, `Network` (checked on `fn`) |
| Standard library | `std.io`, `std.fs`, `std.cli`, `std.env`, `std.time`, `std.date`, `std.path`, `std.str`, `std.map` (hash map), `std.log`, `std.random`, `std.math`, `std.json` (indexed lookup), `std.regex` (cached POSIX patterns), `std.http`, `std.mem` |
| C interop | `extern "C"` calls (`examples/ffi.noct`), `export` (`examples/export.noct`), `--link` |
| Memory | Built-in mark-sweep collector with stress mode and stats; manual `alloc`/`free`, `defer free`, `unchecked`, `raw_alloc`/`raw_free`; custom `settings gc` allocators `default`, `frame`, `pool`, `custom`, `c` with `frame_limit`; `arena` blocks |
| Editions | `edition 0.1` and `edition 0.2`, stability tests, warnings that name replacements |
| Migrate | Reports features; `--to 0.1` or `--to 0.2` rewrites code and warns that the result may differ |
| CLI | `new`, `check`, `test`, `build`, `run`, `fmt`, `lint`, `fix`, `doc`, `explain`, `guide`, `migrate`, REPL |
| Caches | Incremental check cache, selective test cache, `run` binary cache under `.noctis/` |
| Backends | C (gcc, default), experimental LLVM (clang, scalar/text/list subset), WebAssembly (playground subset) |

Not built yet: interfaces with default methods, generics, recoverable error values, a JSON tree type, SQLite, game helpers, contracts and proofs, a debugger, profiler, LSP, packages, mobile targets, a desktop or web UI toolkit, and an MCP server. See [`docs/limits.md`](docs/limits.md) for the full list.

## Learn Noctis

- [`docs/learn.md`](docs/learn.md): a step-by-step course from your first program to classes, the standard library, tests and C calls. Start here.
- [`docs/tour.md`](docs/tour.md): every feature that works today, with a tested example each.
- [`docs/cli.md`](docs/cli.md): every command and flag, with real output.
- [`docs/spec.md`](docs/spec.md): the language rules.
- [`docs/architecture.md`](docs/architecture.md): the compiler, backends and caches.
- [`docs/roadmap.md`](docs/roadmap.md): working, partial and planned features.
- [`docs/limits.md`](docs/limits.md): what does not work yet.
- [`docs/blood-review.md`](docs/blood-review.md): what Blood does for speed, what Noctis copied, and measured comparisons.
- [`docs/releases.md`](docs/releases.md): release notes and what is planned for 0.2.

Inside the compiler, `noctis guide` prints a short standard-library and syntax guide, and `noctis explain <code>` explains every error code.

## Measured results

Measured on 2027-01-02 with Node v24.22.1, gcc 13.3.0 and clang 18.1.3, x86-64 Linux, no rustc installed. Wall-clock milliseconds per whole process; one warm-up run is not counted. Full method and raw timings are in [`benchmarks/RESULTS.md`](benchmarks/RESULTS.md) and `benchmarks/results.json`.

### Ported Blood tasks (C backend, `--opt 2`)

| Task | Noctis C | Blood `--release` | Noctis / Blood (min / median) |
|---|---|---|---|
| JSON filter, 3000 keys, 35,671 bytes | 2.38 / 2.77 ms | 3.27 / 3.75 ms | 0.73x / 0.74x (Noctis faster) |
| Regex search, 2000 lines, same pattern | 2.04 / 2.21 ms | 3.77 / 3.91 ms | 0.54x / 0.57x (Noctis faster) |
| Float parser, 2,000,000 parses | 13 / 14 ms | 22.22 / 23.10 ms | 0.59x / 0.61x (Noctis faster) |

JSON lookups use a one-pass index of the top-level object with a hash table. Regex caches 16 compiled patterns and uses `strstr` for literal patterns. `float()` uses an exact decimal parser with `strtod` only as a fallback. The LLVM backend cannot build these three tasks yet (E160).

### Core tasks (C vs LLVM, best / median ms)

| Benchmark | LLVM `-O3` | LLVM `-O3` + ThinLTO | C `-O2` | LLVM / C (min / median) | Output |
|---|---|---|---|---|---|
| fib | 11.48 / 14.62 | 11.32 / 15.24 | 10.22 / 11.74 | 1.12x / 1.25x (LLVM slower) | `832040` |
| sum | 71.69 / 77.30 | 72.78 / 80.19 | 67.34 / 70.30 | 1.06x / 1.10x (LLVM slower) | `3749999775000003` |
| sieve | 11.29 / 13.43 | 12.88 / 15.76 | 14.76 / 16.56 | 0.76x / 0.81x (LLVM faster) | `78498` |
| sieve_prealloc | 25.81 / 27.86 | 31.81 / 43.94 | 37.68 / 44.42 | 0.68x / 0.63x (LLVM faster) | `78498` |

Noctis C builds use gcc `-O2` by default and LLVM builds use clang `-O3` by default; `--opt 0-3` overrides both. `noctis run` keeps built binaries in `.noctis/run-cache/`; hello went from 516.8 / 584.0 ms cold to 311.8 / 325.9 ms cached (min / median).

Incremental check and selective tests in `examples/project`:

| Action | Measured |
|---|---|
| First `noctis check` | 11.2 ms |
| Cached `noctis check` | 1.1 ms |
| First `noctis test` (3 tests, includes binary build) | 253 ms (198 ms build) |
| Second `noctis test` (no changes) | 12 ms, all 3 skipped |
| `noctis test` after changing `square` only | 2 tests ran, 1 skipped; 254.8 ms total (219 ms rebuild) |

These are single measurements on a development machine. Run `node benchmarks/run.mjs` on your hardware before you rely on the numbers.

## Website and playground

The site in `site/` uses `@astryxdesign/core`, Vite and React. It has a home page, docs pages at `/docs/<slug>` (browser back and forward work), a playground that compiles Noctis to WebAssembly in the browser, install steps, measured benchmarks, and the roadmap. The theme is dark navy with an amber accent and no gradients.

```sh
cd site
npm install
npm run build                  # tsc -b && vite build
npm run dev                    # http://localhost:3000
npx playwright test            # site tests (needs a Chromium)
```

Production is served from `freebuff-site.json` through `site/worker.mjs` and `site/dist`:

- Production: https://noctis-v0nys3.freebuff.site
- Preview: https://noctis-v0nys3-preview.freebuff.site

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

Errors print as `file:line:col: error CODE: message` with a `help:` line when a fix is known. `--json` returns the same fields as a JSON object.

## Layout

```text
compiler/src/       TypeScript compiler, CLI, runtime C, C, LLVM and WASM backends
compiler/test/      Node test suite and stability programs
examples/           Runnable programs, C interop, and the incremental project demo
benchmarks/         Scripts, sources (Noctis, Blood, C, Rust), results.json, RESULTS.md
docs/               learn.md, tour.md, spec.md, cli.md, architecture.md, roadmap.md, limits.md
skills/noctis/      Agent skill file for Noctis
site/               Astryx + Vite website and its Playwright spec
scripts/            Compiler build, WASM smoke test, install.sh
```

## Limits and rough edges

- 0.2.0 is a working base. The larger design (interfaces, generics, recoverable error values, contracts, SQLite, game helpers, packages, desktop and mobile apps) is planned and not built. See [`docs/limits.md`](docs/limits.md).
- The LLVM path covers scalars, text and lists only. Maps, manual memory, `settings gc` allocators, `unchecked` and `arena` blocks are C backend only and report E160 on LLVM.
- The collector is conservative over the C stack and is used by the C backend.
- The WebAssembly backend is a separate path with a subset: numbers, bools, text, control flow and calls.
- The formatter only trims whitespace. The REPL does not keep variables between lines.
- Blood source compatibility and C++ linking are not tested.
- Only Linux was tested. macOS and Windows are not tested.
- The npm package is not published.

## Contributing

Read [`CONTRIBUTING.md`](CONTRIBUTING.md) and the [good-first-issues list](good-first-issues.md). Every change needs a test or a measured run. Run `npm test` before you open a pull request.

## License

MIT. See [`LICENSE`](LICENSE).
