# Good first issues

Small, self-contained tasks for a new contributor. Each one names the files to
start in and how to show it works. Open an issue before a language change so
the design is agreed first. Read `CONTRIBUTING.md` for setup, style, and the
test helpers.

| # | Task | Main files |
|---|---|---|
| 1 | `fmt` re-indents blocks | `compiler/src/cli.ts` |
| 2 | REPL keeps variables between lines | `compiler/src/cli.ts` |
| 3 | Operator overloading for structs | `parser.ts`, `sema.ts`, `codegen_c.ts` |
| 4 | Generic functions and classes | `parser.ts`, `types.ts`, `sema.ts`, `codegen_c.ts` |
| 5 | Interfaces with default methods | `parser.ts`, `types.ts`, `sema.ts`, `codegen_c.ts` |
| 6 | Map type | `runtime_c.ts`, `sema.ts`, `codegen_c.ts` |
| 7 | JSON encode and decode | `runtime_c.ts`, `sema.ts`, new `std.json` calls |
| 8 | Error values from `fail` | `types.ts`, `sema.ts`, `codegen_c.ts`, `runtime_c.ts` |
| 9 | Real debugger for `noctis debug` | `compiler/src/cli.ts`, `codegen_c.ts` |
| 10 | Profiler for `noctis profile` | `compiler/src/cli.ts`, `runtime_c.ts` |
| 11 | Language server for `noctis lsp` | `compiler/src/cli.ts`, `compiler/src/index.ts` |
| 12 | `noctis bind` from C headers | `compiler/src/cli.ts`, new binding generator |
| 13 | Windows path and compiler support | `compiler/src/cli.ts`, `project.ts` |
| 14 | More benchmarks | `benchmarks/run.mjs`, `benchmarks/src/`, `benchmarks/RESULTS.md` |
| 15 | Grow the WebAssembly playground subset | `compiler/src/codegen_wasm.ts`, `site/src/pages/Playground.tsx` |

## 1. `fmt` re-indents blocks

Today `noctis fmt` only trims trailing spaces and extra blank lines. Make it
re-indent block bodies by 4 spaces, keep string literals unchanged, and keep
line breaks where they are. Add a `--check` test that fails on badly indented
input and passes after formatting.

Start in `compiler/src/cli.ts` (the `fmt` command). Add tests in
`compiler/test/compiler.test.mjs`. Done when `fmt` keeps all existing tests
green, the new tests pass, and `examples/*.noct` do not change under `fmt`.

## 2. REPL keeps variables between lines

Today each REPL line runs alone, so `let x = 2` is gone on the next line. Keep
a session table of declared names, their types, and their runtime values
between entries. Recompile the accumulating program or interpret it, but keep
the output identical to a single file. Add `:reset` and `:quit` commands.

Start in `compiler/src/cli.ts` (the REPL loop). Test by piping lines to
`noctis` and asserting the output. Done when a two-line program with a variable
works and an expression line prints its value.

## 3. Operator overloading for structs

Let a struct define operators like `Vec2 + Vec2`:

```noctis
struct Vec2 {
    x: f64
    y: f64
    fn add(self, other: Vec2) -> Vec2 { return Vec2 { x: self.x + other.x, y: self.y + other.y } }
}
```

Use one clear syntax for the declaration and say why in the issue. Check both
sides' types, report a normal diagnostic when no operator matches, and add a
test that uses `+`, `-`, and `==` on a struct.

Start in `compiler/src/parser.ts`, `types.ts`, `sema.ts`, `codegen_c.ts`. Add
`examples/operators.noct` once it works, and update `docs/roadmap.md`, the
README table, and the site Roadmap page.

## 4. Generic functions and classes

Support type parameters such as `fn first<T>(xs: [T]) -> T` and
`class Box<T>`. This is a design change: write the proposal in an issue first.
Start with monomorphisation in the checker: collect concrete type arguments at
call sites, instantiate a copy per type, and report E097 no more. Keep plain
untyped code working as it does now.

Start in `compiler/src/types.ts` and `sema.ts`, then `codegen_c.ts`. Done when
generic `first`, `map`-style helpers, and a generic class field pass tests and
`npm test` stays green.

## 5. Interfaces with default methods

Add an `interface` declaration with method signatures and optional default
bodies. A class lists the interfaces it implements. The checker must require
every method, the C backend must keep virtual dispatch working, and calling an
interface method on a class that lacks it must fail at check time.

Start in `compiler/src/parser.ts`, `types.ts`, `sema.ts`, `codegen_c.ts`. Add a
test with two classes implementing one interface and one using its default
method. Update the roadmap and docs after the tests pass.

## 6. Map type

Add a hash map value type, for example `let m: {str: i64} = ...` or `Map<str, i64>`
(agree on syntax in an issue). Needs a runtime hash table in C, index read and
write, `has`, `delete`, `len`, and iteration. The collector must trace keys and
values.

Start in `compiler/src/runtime_c.ts`, `sema.ts`, `codegen_c.ts`. Add tests for
insert, overwrite, missing key, delete, and GC stress with many entries.
Record map allocation in the docs and site stdlib page.

## 7. JSON encode and decode

Add `std.json.parse(text)` and `std.json.stringify(value)` for a small value
type that covers numbers, text, bools, lists, and maps. No network, no files:
the calls take text and return text or a value. Report a clear runtime error
with the byte offset on bad input.

Start in `compiler/src/runtime_c.ts` and register the calls in `sema.ts`.
Done when round-trip tests cover nested lists, escapes, numbers, and an invalid
JSON error. Add a `needs`-free note to the stdlib docs and site Docs page.

## 8. Error values from `fail`

Today a `fail` stops the program. Make a `fails Name` function return an error
value that a caller can handle with a `match` or `try` form. Keep the current
plain behavior: a plain function or `main` that does not handle a failure still
stops with a message. This is a design change; agree on syntax in an issue.

Start in `compiler/src/types.ts`, `sema.ts`, `codegen_c.ts`, `runtime_c.ts`.
Done when a failing function can be caught, inspected for its name and message,
and passed up without stopping the program. Update `docs/spec.md`, README, and
the roadmap.

## 9. Real debugger for `noctis debug`

`noctis debug` prints "not implemented" and exits 2. Make it build with debug
symbols, start the program stopped at `main`, and accept breakpoints, step,
continue, and print variable. A terminal UI is enough. Add a `--json` or
scripted input mode so a test can drive it.

Start in `compiler/src/cli.ts` (`debug` command) and `codegen_c.ts` (emit gcc
`-g` and line tables). Done when a test sets a breakpoint on a line, runs, and
sees the expected variable value.

## 10. Profiler for `noctis profile`

`noctis profile` prints "not implemented". Add per-function timing around
generated functions when profiling is on, and print a sorted table of calls
and total time. `noctis tune` can stay unimplemented or print hints from the
same data.

Start in `compiler/src/cli.ts` and `runtime_c.ts`. Done when a test runs a
program that calls one function many times and the profile output lists that
function with a positive count. Do not put measured claims in the docs from a
single run.

## 11. Language server for `noctis lsp`

`noctis lsp` prints "not implemented". Add an LSP over stdio that uses the
existing checker. Minimum: publish diagnostics on open and change, list
built-in functions for completion, and jump to a declaration in the same
project. The compiler API in `compiler/src/index.ts` already returns
diagnostics with line and column.

Start in `compiler/src/cli.ts`. Test without an editor by sending JSON-RPC
messages to stdin and checking the diagnostics response. Document the setup
for one editor in `docs/` and update the roadmap item.

## 12. `noctis bind` from C headers

`noctis bind` prints "not implemented". Read a small C header and write a
`.noct` file of `extern "C" fn` lines for the functions whose arguments and
return types fit the C ABI (`i64`/`int64_t`, `f64`/`double`, `bool`, `cstr`/
`char*`). Skip anything else with a comment. No full C parser: handle simple
prototypes and typedefs first.

Start in `compiler/src/cli.ts` and add a new `compiler/src/bind.ts`. Done when
a test binds a header with three functions, two of which fit, and the output
passes `noctis check`.

## 13. Windows path and compiler support

The CLI was tested on Linux only. Audit path joins and process spawning in
`compiler/src/cli.ts` and `project.ts`: use `node:path`, quote paths with
spaces, handle `.exe` output names, and pick a gcc executable name. Add a test
that runs with paths that contain spaces on Linux. If you have Windows, run
`npm test` there and report the result.

Done when paths with spaces pass and the README stops calling Windows
untested only after a real Windows run is recorded.

## 14. More benchmarks

Add at least two new kernels with matching Noctis, C, and Rust versions, for
example: string building, class allocation and virtual calls, or list
growth. Keep each program short and print one checksum. Extend
`benchmarks/run.mjs` and run `node benchmarks/run.mjs` so `results.json` and
`RESULTS.md` are measured, not written by hand.

Files: `benchmarks/run.mjs`, `benchmarks/src/`, `benchmarks/RESULTS.md`. The
site Benchmarks page reads `results.json` automatically. Do not record Rust
numbers from anywhere except a machine with `rustc`.

## 15. Grow the WebAssembly playground subset

The playground backend rejects classes, structs, lists, and text joins with
E090. Pick one piece, for example list literals with `len` and indexing, or
text joins, and implement it in `compiler/src/codegen_wasm.ts`. Keep the
existing subset tests green and add a test that runs the module in Node.

Files: `compiler/src/codegen_wasm.ts`, `compiler/test/compiler.test.mjs`,
`site/src/pages/Playground.tsx`, `site/src/data/examples.ts`, and the
`playground` docs page in `site/src/pages/Docs.tsx`. Update the list of what
the playground supports in the same change.
