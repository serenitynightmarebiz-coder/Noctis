# What Noctis 0.2 does not do yet

Noctis 0.2.0 is a working base. This page states plainly what is missing, so
you do not have to find out by trying. The full target design covers much
more; the sections at the end say where each part is meant to land.

## Language

- No interfaces with default methods, traits or `impl`. The parser reports
  E097/E098 for declarations it does not support.
- No generics. `[T]` lists work for the built-in element types only.
- No namespaces.
- Enums can be declared and are type checked, but you cannot create an enum
  value yet.
- `fail` stops the program with a message and exit code 1. There are no
  recoverable error values.
- Lists of struct values and lists of `void` are errors.
- No structured concurrency or tasks.
- No `requires`/`ensures` contracts and no proofs.
- No editions beyond 0.1 and 0.2.

## Memory

- Built-in mode: a mark-sweep collector with a conservative scan of the C
  stack plus exact roots for local values.
- Manual mode exists on the C backend: `alloc`/`raw_alloc` give a `raw` buffer,
  `buf[i]` needs `unchecked { ... }`, `defer free(buf)` frees on block exit, and
  `free`/`raw_free` free now. `defer` supports only `defer free(name)`.
- Custom mode exists on the C backend: `settings gc { allocator: ... }` with
  `default`, `frame` (with `frame_limit`), `pool`, `custom` (`alloc:`/`free:`
  functions) and `c` (linked `noctis_alloc`/`noctis_free`), plus `arena name { }`
  blocks. `allocator: c` needs a linked C file that defines those two symbols.
- No raw pointers or `&`/`*` types; a raw buffer is indexed only.
- Maps, manual memory, custom allocators, `unchecked` and `arena` blocks give
  E160 on the LLVM backend. They work on the C backend only.
- `NOCTIS_GC_STRESS=1` and `NOCTIS_GC_STATS=1` exist for testing and counting.
- The C backend builds with gcc `-O2` by default; `--opt 0-3` overrides it. The
  LLVM path builds with clang `-O3` by default.
- The collector is a simple stop-the-world mark-sweep. It does not shrink
  pause times or free abandoned cycles.

## Standard library

Built in: printing, `input`, `len`, `int`, `float`, `str`, `assert`, `std.io`,
`std.fs` (read, write, exists), `std.cli.args`, `std.env.get`,
`std.time.now_ms`, `std.time.sleep`, `std.random.next`, `std.math` (sqrt,
floor, ceil, sin, cos, pow, abs, min, max), `std.json` (encode, build an
object/array string, `has`, `keys`, `get_str`/`get_raw`/`get_i64`/`get_f64`/`get_bool`
on a flat top-level object, cached index), `std.regex` (`is_match`/`find`/`replace`, POSIX
extended regex, compiled patterns cached), `std.date` (UTC `now_ms`, `format`, `parse`),
`std.path` (`join`, `dirname`, `basename`, `ext`), `std.str` (`split`, `trim`, `upper`, `lower`,
`contains`, `starts_with`, `ends_with`, `replace`), `std.map` (open-addressed hash map with text
keys and text or `i64` values, type `Map`; `new`, `set`, `set_i64`, `get`, `get_i64`, `has`,
`delete`, `keys`, `len`), `std.log` (`info`/`warn`/`error` to stderr),
`std.http` (`get`/`post`), `std.mem.live_bytes`/`live_objects`.

Not built in: a JSON DOM/parse tree or nested member lookup, a compiled
regex handle value in the language (the runtime caches patterns), text indexing/splitting,
SQLite, game helpers (Vec2/Vec3, input, audio, window, UI). New `std.date`, `std.path`
and `std.log` and `std.map` calls work on the C backend only; the LLVM path gives E160 for them.

## Interop and platforms

- C interop works through `extern "C"`, `export fn`, `--link` and `--lib`.
  C++ files can be linked with g++ but C++ linking is not covered by tests.
- Blood compatibility is not implemented and not tested. No Blood program or
  library was run against Noctis 0.1.
- WebAssembly is a separate, limited backend: numbers, text values, `bool`,
  control flow, functions and `print`. Classes, structs, lists and text joins
  are not in it; code outside the subset reports E090 in the playground.
- Linux x86-64 is the only tested platform. macOS and Windows are untested.
- Android and iOS are not targets.

## Tooling

- `noctis debug`, `profile`, `tune`, `bind` and `lsp` are not implemented; they
  say so and exit with code 2.
- No packages, no package manager, no central registry.
- No MCP server. The repo does include an agent skill file and `noctis doc`.
- No VS Code or Zed extensions.
- No hot reload for games.
- `fmt` only trims whitespace.
- The REPL does not keep variables between lines.
- No runtime profiler, no debugger, no SIMD types, no automatic parallel
  loops.

## Website and docs

- The site's playground covers the WebAssembly subset only.
- The docs pages describe 0.1; features from the design are marked as future.
- The site is rebuilt by hand; it is not deployed by CI on every commit.

## Benchmarks and speed

- Our four tasks are fib, sum, sieve and sieve_prealloc. Rust numbers are absent
  because `rustc` was not installed on the build machine; nothing is estimated.
- LLVM (`clang -O3`) vs C (`gcc -O2`), 10 runs, min / median in ms: fib 1.12x / 1.25x
  (LLVM slower), sum 1.06x / 1.10x (LLVM slower), sieve 0.76x / 0.81x (LLVM faster),
  sieve_prealloc 0.68x / 0.63x (LLVM faster). Ratio = LLVM -O3 / C -O2. Numbers move a few
  percent between runs on this shared VM.
  - fib loss: the recursive fib binary is tiny and process startup dominates; compute
    time is close, and the LLVM binary started about 0.5-1 ms slower than the gcc binary
    on this VM.
  - sum loss: the LLVM loop keeps two induction counters and emits two 64-bit multiply
    magic-divide sequences per unrolled pair; gcc's C loop is slightly tighter. Measured
    between about 2% and 10% slower across runs.
- LLVM `-O3` + ThinLTO (`--lto thin`) was measured separately on all four tasks. It
  built and ran correctly, but it was not faster than plain `-O3` here (all tasks are
  one module already): fib 11.32 / 15.24 ms, sum 72.78 / 80.19 ms, sieve 12.88 / 15.76 ms,
  sieve_prealloc 31.81 / 43.94 ms vs `-O3` 11.48 / 14.62, 71.69 / 77.3, 11.29 / 13.43,
  25.81 / 27.86 ms.
- Ported Blood task comparison (Blood 0.0.30; sources in `benchmarks/src/ported/`):

  | Task | Noctis C -O2 | Blood --release | Noctis / Blood (min / median) | Notes |
  |---|---|---|---|---|
  | JSON filter, 3000 keys | 2.38 / 2.77 ms (was 374.28 / 384.14) | 3.27 / 3.75 ms | 0.73x / 0.74x | One-pass cache of the top-level object with a hash index, rebuilt when the text changes |
  | Regex search, 2000 lines | 2.04 / 2.21 ms (was 33.94 / 37.85) | 3.77 / 3.91 ms | 0.54x / 0.57x | Compiled patterns cached (16 slots); literal patterns use `strstr` |
  | Float parser, 2,000,000 parses | 13 / 14 ms (was 164.53 / 177.49) | 22.22 / 23.10 ms | 0.59x / 0.61x | Exact fast decimal parser (Clinger path, `strtod` fallback for hard input) |

  Noctis C is faster than Blood on all three tasks on this machine (2027-01-02 run).
  The LLVM backend cannot build these three tasks yet (E160: `std.fs.read`,
  `std.regex.is_match`, `float`). Rust is absent (no rustc). No three-mode numbers
  yet, because only the builtin memory mode exists. Full details: `docs/blood-review.md`,
  `benchmarks/RESULTS.md`, `benchmarks/results.json`.

## Editions, the LLVM path, and `migrate`

- `edition 0.1` files compile and run, and the suite covers two stability programs.
  Only one deprecation warning exists today: W010, the string form of `fail`.
- The typed IR is built for every checked program. The LLVM IR emitter covers scalars,
  `print`/`println`, text literals and `+` joins, `len`, `str(x)`, text `==`/`!=`, and
  lists of `i64`/`f64`/`bool`/`str` with index read and write, `push`, `pop`, `len`, and
  `for x in list`. Structs, classes, enums, methods, `assert`, `fail`, `defer`, `unchecked`,
  `arena`, string indexing, printing a whole list, extern calls, and types outside this list
  give E160 and the build falls back to C.
- Text and list operations are emitted as inline IR (no shim calls); helpers such as
  `n_str_concat` and `n_list_new` are `alwaysinline` functions in the same module, and string
  literals are static globals. The C shim in `runtime_llvm.ts` holds only failure exits and
  `main`, and uses malloc without free. Bounds checks are removed for `for x in list` elements
  and for `for i in 0..len(xs)` when the body cannot change the list length and does not
  assign `i`. Checks are not hoisted out of general loops; an unproved index keeps its inline
  check. `--lto thin` adds `-flto=thin` with `ld.lld`; `--lto off` is the default. The C
  runtime options (`NOCTIS_GC_STRESS`, `NOCTIS_GC_STATS`, `NOCTIS_TIME_REPORT`, arena) apply
  to C builds only. `--target c` forces the C backend.
- LLVM builds were checked with clang 18.1.3 (Ubuntu 24.04) and run in the `llvm-check.yml`
  workflow on ubuntu-latest. That workflow measures the four benchmarks on both backends; the
  table is in `benchmarks/RESULTS.md` under "LLVM backend". In the measured run LLVM was
  slower on fib (1.12x / 1.25x of C -O2) and sum (1.06x / 1.10x), and faster on sieve
  (0.76x / 0.81x) and sieve_prealloc (0.68x / 0.63x). ThinLTO was not faster than plain
  `-O3` on these single-module tasks. Earlier runs before inline IR had LLVM slower on all
  four.
- `noctis run` caches the built binary in `.noctis/run-cache/`, keyed by source content,
  entry, backend, `--opt`, `--lto`, compiler/tool versions and linked files. Measured on this
  VM: hello 311.8 / 325.9 ms (min / median) cached vs 516.8 / 584.0 ms cold; fib
  379.2 / 407.4 ms vs 675.0 / 725.2 ms cold. Most of the cached time is Node startup.
- `noctis migrate FILE` reports features and builtin/stdlib calls. `--to 0.1` lowers
  properties to `get_`/`set_` methods and overloaded operators to `op_add`/... method calls,
  and pins edition 0.1. `--to 0.2` rewrites `fail "text"` to a named failure (marked unsure,
  because the stderr text changes) and pins edition 0.2. Each rewrite rule table entry is
  tested in `compiler/test/migrate.test.mjs`.
- Not lowered yet: generics do not exist in the language; `for x in list` is accepted by both
  editions so it is not lowered; there are no memory-model or concurrency rewrites. A `fail`
  with a non-literal message cannot be lowered and is listed with its line. `migrate` writes
  `FILE.bak`, runs `check` and `test`, marks unsure spots in the code, and always warns that
  the result may not be trusted as it is.
- Interfaces with default methods, error values, generics, a JSON DOM parser and
  compiled regex handles are not implemented yet.

## Where this goes next

These are targets, not promises. A feature lands when it works and a real
program runs it.

- **0.3:** interfaces with default methods, generics and recoverable error
  values; desktop, mobile and web UI toolkit; Blood compatibility; packages;
  structured concurrency; debugger and profiler.
- **Later:** contracts and proofs, LSP and MCP server, Windows and macOS, games.

The full target design is the project's design document. The implemented rules
are in [spec.md](spec.md); every working feature is in [tour.md](tour.md).
