# Noctis 0.1 language specification

This is the implemented subset. Anything not listed here is either rejected by the parser with
E097/E098 or is not checked yet. Operator and property signature errors use E150.

## Source and grammar

- Files end in `.noct` and are UTF-8. Line comments start with `//`.
- A program is a list of declarations: functions, plain functions, structs, classes, enums,
  `extern "C"` declarations, `export` functions, `test` blocks, and `import "file.noct"`.
- Declarations are order-independent inside a project. `import` loads a file relative to the
  importing file; names become available directly. Cycles are E061, missing files E060,
  duplicate names E020.
- Statements end at a newline or `;`. Blocks use `{ }`.

## Two function styles

- `fn name(a: T, ...) -> R needs E1, E2 fails F1 { ... }` is strict. Effect and failure lists are
  required for `print`, `std.fs.*`, `std.cli.args`, `std.env.get`, `std.time.*`, `std.date.now_ms`,
  `std.log.*`, `std.random.next`,
  and `fail`. A missing effect is E040; a missing failure set is E041.
- `name(a, b) { ... }` is plain. Parameters infer their types from call sites. Effects and
  failures are not checked on plain functions, and `main` is always lenient.
- Plain and strict functions can call each other. A strict function calling a plain function
  inherits the plain function's effects.

## Types

`i64`, `f64`, `bool`, `str`, `cstr`, `void`, `[T]`, `struct` values, `class` references, and
enums (declaration and checking; enum values are not constructible in 0.1).

- `let x = ...` infers a type; `let x: T = ...` fixes it. `const` forbids reassignment (E051).
- `move x` hands a value to a call; using it afterward is E050.
- Text joins with `+`; the right side may be `str`, `i64`, `f64`, or `bool` and is converted.
- Lists are growable and indexable with `len()`, `push(value)`, `pop()`, and `xs[i]`. Lists of
  struct values and lists of `void` are errors. Out-of-range indexes stop the program.
- `i64` arithmetic is 64-bit; `/` and `%` by zero stop the program. `f64` uses IEEE double.
- Structs are value types with methods `fn m(self)`. Classes are reference types with single
  inheritance (`class Dog extends Animal`), virtual methods, and a `fn new(...)` constructor.
  A base constructor with no parameters runs automatically before the derived one. Access is
  through `self`.

## Control flow

`if`/`else`, `while`, `for i in a..b` (exclusive end), `break`, `continue`, `return`, and
`fail [message]`. In a strict function, `fail` is allowed only when the header lists a failure
(E041). In 0.1 `fail` prints a message and exits with code 1; there are no recoverable error
values.

## Effects

| Effect | Calls that need it |
|---|---|
| `Console` | `print`, `println`, `input`, `std.io.print`, `std.io.println`, `std.io.input` |
| `FileSystem` | `std.fs.read`, `std.fs.write`, `std.fs.exists` |
| `Env` | `std.cli.args`, `std.env.get` |
| `Clock` | `std.time.now_ms`, `std.time.sleep` |
| `Random` | `std.random.next` |

`std.math.*` needs no effect.

## Memory

All strings, lists, and class objects are allocated on a managed heap by the C runtime. The
collector is a conservative mark-sweep: it scans the C stack (with spilling of registers around
entry, via `setjmp` in the runtime) and the payload words of live allocations for pointers into
the allocation table, marks reachable objects, and frees the rest. It does not know static types.
`NOCTIS_GC_STRESS=1` collects on every allocation; `NOCTIS_GC_STATS=1` prints allocation counts.

Programs build at gcc `-O0` by default because the conservative stack scan is only verified at
`-O0` and in the sieve benchmark at `--opt 2`.

Noctis has three memory modes:

- **Built-in (default):** the managed heap above.
- **Manual:** `alloc(n)` and `raw_alloc(n)` return a `raw` buffer of `n` 64-bit slots;
  `b[i]` reads or writes a slot inside `unchecked { ... }`; `defer free(b)` frees on exit from
  the block; `free(b)` and `raw_free(b)` free now. `defer` supports only `defer free(name)`.
  Using a variable after `free` is E120.
- **Custom:** one `settings gc { allocator: default | frame | pool | custom | c,
  frame_limit: N, alloc: name, free: name }` block chooses where `alloc` gets memory.
  `frame` frees buffers at function exit and an `arena name { ... }` block frees raw buffers
  at block exit. `pool` reuses a pool of `frame_limit` bytes. `custom` needs functions
  `(i64) -> raw` and `(raw) -> void`. `c` needs linked `noctis_alloc` and `noctis_free`.

Manual and custom memory are lowered by the C backend only; the LLVM path reports E160.

## C ABI

- `extern "C" fn name(a: i64, b: f64, ...) -> T` declares a C function. It needs no body.
- `export fn name(...) -> T` exposes a C symbol with the plain name. Build with `--lib` when
  there is no `main`.
- Boundary types are `i64`, `f64`, `bool`, `cstr`, and `void`. `str` converts to `cstr` at a C
  call. Anything else is E095.
- `--link file.c` (or `.cpp`/`.cc`, compiled with g++) adds files to the link. Only C linking is
  covered by tests.

## Diagnostics

Syntax and type errors use codes E000 to E003, E010, E020 to E022, E030 to E037, E040, E041,
E050, E051, E053, E060, E061, E070, E090, E095, E097, E098, E150, E160, E170, E171, and
W001, W010. `noctis explain <code>`
prints the meaning and an example. Errors print with file, line, column, and an optional
`help:` fix. `--json` gives `{ ok, diagnostics: [{ code, severity, message, line, column, file,
fix? }] }`.

## Operators and properties

- Inside a struct or class body, a binary operator declaration takes exactly one operand
  parameter with a type and an optional return type: `operator + (other: T) -> R { ... }`.
  Supported operators: `+ - * / % == != < <= > >=`.
- A property declares a name, a type, and a get and/or set block:
  `property name: T { get { ... } set(v) { ... } }`.
- Reading `x.p` calls the `get_p` accessor with `x` as `self` and needs a `get` block.
- Assigning `x.p = v` calls the `set_p` accessor with the property type for `v` and needs a
  `set` block.
- A binary operator on struct or class values must match the declared operand type;
  otherwise E150.

## Editions

- A file pins its rules with `edition 0.1` or `edition 0.2` at the top. Files without the
  directive use edition 0.2.
- Edition 0.2 adds the W010 warning: the string form `fail "text"` is deprecated; the
  replacement is a named failure (`fails Name` and `fail Name`). Edition 0.1 files keep the
  old rules and get no warning.
- An unknown or future edition gives E170. The message names the edition and the compiler
  version. A missing version gives E171.
- `compiler/test/stability/` holds edition 0.1 programs. The test suite compiles and runs them
  on every change, so a breaking change fails the build.

## Migration

- `noctis migrate FILE` reports the features and builtin/stdlib calls a file uses and which
  edition each needs. It does not change the file.
- `noctis migrate FILE --to 0.1` pins edition 0.1 and lowers properties to `get_<name>` and
  `set_<name>` methods (reads and writes are rewritten too), and lowers overloaded operators
  to plain method calls (`op_add`, `op_sub`, `op_mul`, `op_div`, `op_mod`, `op_eq`, `op_ne`,
  `op_lt`, `op_le`, `op_gt`, `op_ge`). The program keeps the same output.
- `noctis migrate FILE --to 0.2` pins edition 0.2 and rewrites `fail "text"` to a named
  failure (`fail Name`, with `fails Name` added to the function header). The failure name
  comes from the message text, so the stderr text changes; each such spot is marked unsure
  with a `// migrate (unsure): ...` comment and listed in the report.
- Rewrite rules live in one table per edition pair (`REWRITE_RULES` in
  `compiler/src/migrate.ts`). `compiler/test/migrate.test.mjs` checks the table and tests both
  directions, unsure spots, and features that cannot be lowered.
- An unsure spot is still rewritten and flagged in the code and the report. A feature that
  cannot be lowered (for example `fail` with a non-literal message) is left as it is and
  listed with its line and what to change by hand. Nothing is dropped silently.
- `migrate` writes the original to `FILE.bak`, then runs `check` and `test` on the result. It
  always warns that the result may not be trusted, tells the user to review the diff or backup
  and run their own tests, and states that a passing check or test run is not proof that the
  program still does what it did.

## Backends

- The C backend through gcc is the fallback and the complete native backend. It handles every
  feature the LLVM path does not.
- A typed IR (`compiler/src/ir.ts`) carries types, effects and the memory mode. The LLVM IR
  emitter (`compiler/src/llvm.ts`) covers the core scalar, text and list subset: `i64`, `f64`,
  `bool`, `str`, `void` returns, arithmetic, comparisons, `if`, `while`, `for a..b`,
  `for x in list`, direct calls, `print`/`println` (also `std.io.*`), `len`, `str(x)`, text
  literals and `+` joins, `==`/`!=` on text, and lists of `i64`/`f64`/`bool`/`str` with index
  read and write, `push`, `pop`, `len`, `.len` and `[]` literals. Other features give E160.
- The LLVM module calls libc `printf` with format strings emitted in the module. Text joins,
  number-to-text conversion, `len`, and list storage use a small C runtime shim
  (`compiler/src/runtime_llvm.ts`) compiled and linked with the program. Whole number
  division and modulo by zero stop with the same messages as the C backend.
- `noctis build` uses the LLVM path when `clang` or `llc` is installed and the program lowers.
  `--target c` forces C; `--target llvm` forces LLVM. Otherwise it falls back to C, and the
  build line names the backend.
- `.github/workflows/llvm-check.yml` installs clang on ubuntu-latest, builds and runs
  `examples/fib.noct`, `examples/greet.noct` and `benchmarks/src/sum.noct` with `--target llvm`,
  and measures the four benchmarks on both backends. The table is in `benchmarks/RESULTS.md`
  under "LLVM backend" and in `benchmarks/results.json` as `llvmBackend`.
- The WebAssembly backend is separate and covers the subset described in the tour.

## Not in 0.1

Interfaces with default methods, traits, `impl`, namespaces, generics, maps, JSON, HTTP,
dates, regex, SQLite, game helpers, contracts, proofs, SIMD, debuggers, and profilers.
The parser reports E097/E098 for unsupported declarations, and code that is outside the
WebAssembly subset reports E090 in the browser playground.
