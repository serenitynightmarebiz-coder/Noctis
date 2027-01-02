# Noctis roadmap

This list matches the site Roadmap page. An item is in "Working" only when a test or a measured
run covers it.

## Working in 0.2

- Compiler in TypeScript: lexer, parser, type checker, C backend, WebAssembly backend.
- Plain style with inference and strict typed style with `needs`/`fails`, `move` checks, and
  `const` checks, mixed in one file.
- Structs (value types), classes with single inheritance, virtual methods, and constructors,
  enums, lists, text, `for`/`while`/`if`, `break`/`continue`, `return`, `fail`.
- Custom binary operators on structs and classes: one operand for binary ops, for example
  `operator + (other: T) -> R` and `Vec2 + Vec2`.
- Properties on structs and classes: `property name: T { get { ... } set(v) { ... } }`,
  read with the `get` accessor and assign with the `set` accessor.
- Built-ins: `print`, `len`, `str`, `int`, `float`, `assert`, `input`, `alloc`, `free`,
  `raw_alloc`, `raw_free`. `std`: `io`, `fs`, `cli`, `env`, `time`, `date`, `path`, `str`, `map`,
  `log`, `random`, `math`, `json` (flat object lookup), `regex` (POSIX ERE), `http`, `mem`.
- Memory in three modes: a conservative mark-sweep collector with `NOCTIS_GC_STRESS` and
  `NOCTIS_GC_STATS` by default; manual `alloc`/`free`/`defer free`/`unchecked` raw buffers; and
  custom `settings gc` allocators (`default`, `frame`, `pool`, `custom`, `c`) with `frame_limit`
  and `arena` blocks. LLVM reports E160 for maps and for manual and custom memory.
- C interop: `extern "C"` calls, `export` functions, C ABI checks, and C linking. Tests call C
  and export to C.
- CLI: `new` (cli, game, web templates), `check`, `test`, `build`, `run`, `fmt` (minimal),
  `lint`, `fix`, `doc`, `explain`, `guide`, REPL, version, help.
- Incremental check cache, dependency-hashed selective test cache, and `noctis run` binary
  cache in `.noctis/`.
- Browser playground with real WebAssembly compilation, five examples, and a 3 second loop
  guard.
- Measured benchmarks: four tasks on the C and LLVM backends (clang `-O3`, `-O3` + ThinLTO)
  and three ported Blood tasks compared with Blood 0.0.30 (`benchmarks/RESULTS.md`). Rust runs
  only when rustc exists. Losses are in `docs/limits.md`.
- Linux with Node 24 and gcc 13 is tested. macOS and Windows are not tested.

## Partial or untested

- C++ interop: C++ files can be linked when they expose C ABI symbols, but only C is tested.
  Blood compatibility is not implemented. Blood 0.0.30 was installed in a scratch folder for
  the speed comparison only; no Blood source or library runs on Noctis.
- Standard library: core functions exist, including `std.map`, `std.date`, `std.path`, `std.str`,
  `std.log`, flat `std.json` lookup, `std.regex`, `std.http`, and `std.mem`. Not built: a JSON
  DOM parser, compiled regex handles, SQLite, game helpers.
- Memory control: raw buffers are indexed only, with no raw pointers or `&`/`*` types.
  `settings gc { allocator: c }` needs a linked C file that defines `noctis_alloc` and
  `noctis_free`. Maps, manual memory, `unchecked` and `arena` work on the C backend only.
- Formatter: trims trailing whitespace and extra blank lines only. It does not re-indent.
- REPL: each line runs alone. Variables do not carry over.
- Fails: failure sets are checked statically, but a fail stops the program. Recoverable error
  values are not built.
- Diagnostics: JSON output exists for check, lint, test, and build. LSP and editor diagnostics
  are not built.
- Migrate: reports features and rewrites between edition 0.1 and 0.2 (properties, overloaded
  operators, string `fail`). Generics and list-loop lowering are not built.

## Not started

- Interfaces with default methods, generic classes and functions, recoverable error values.
- A JSON DOM parser, a compiled regex handle, HTTP server, SQLite, game basics (Vec2, Vec3,
  input, audio, window, desktop/mobile/web UI).
- Optional contracts with `requires` and `ensures`, refinement types, opt-in proofs, property
  tests with shrinking, model checking.
- Effects that let tests swap the file system, clock, and network.
- Debugger with breakpoints, profiler and `tune` commands, SIMD hot-loop types, auto-parallel
  loops where provably safe.
- Game hot reload of code and assets; Android and iOS as real compile targets.
- `noctis bind` for C headers and Rust libraries; unchanged Blood compilation and Blood interop
  with a real Blood install.
- Packages from git URLs and local folders with a generated package site; no central registry.
- LLVM backend lowering for structs, std calls (`std.fs`, `std.regex`, `std.json`), and
  `float`/`int` text parsing; general bounds-check hoisting; ownership/escape analysis.
- Offline agent skill file, MCP server with check and run tools, LSP, VS Code and Zed extensions.
  (The skill file exists at `skills/noctis/SKILL.md`; the MCP server and editor extensions do
  not.)

The design rule for every item: each area gets a built-in path, a custom path, and a manual
path. Beginners never manage memory or setup. Experts control memory, effects, and errors.
