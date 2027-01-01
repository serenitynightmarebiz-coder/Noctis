---
name: noctis
description: Write, check, test, and build Noctis 0.1 programs. Use when a task mentions Noctis, .noct files, or the noctis command.
---

# Noctis 0.1 agent skill

Noctis is a small systems language with two styles in one file. Plain functions are untyped and
garbage-collected. `fn` functions list their effects (`needs ...`) and failures (`fails ...`).
The compiler writes C and calls gcc. A browser playground runs a WebAssembly subset.

## Commands

Run from the Noctis checkout after `npm install && npm run build:compiler`:

```sh
node compiler/dist/noctis.mjs check file.noct [--json]
node compiler/dist/noctis.mjs run file.noct [-- args...]
node compiler/dist/noctis.mjs test [--force] [--json]
node compiler/dist/noctis.mjs lint file.noct
node compiler/dist/noctis.mjs fix file.noct
node compiler/dist/noctis.mjs explain E040
node compiler/dist/noctis.mjs doc
node compiler/dist/noctis.mjs new myapp [--template cli|game|web]
```

If no built CLI exists, build it first: `npm run build:compiler`.

## Rules for generated code

- Start files with a `main { ... }` block. A plain function needs no `fn` and no types:
  `greet(name) { print("hi", name) }`.
- Use strict style when the task asks for types, effects, or failures:

```noctis
needs Console

fn greet(name: str) -> void needs Console {
    let msg: str = "hi " + name
    std.io.print(mut msg)
}
```

- Effects: `print`, `println`, `input`, `std.io.*` need `Console`; `std.fs.*` needs
  `FileSystem`; `std.cli.args` and `std.env.get` need `Env`; `std.time.*` needs `Clock`;
  `std.random.next` needs `Random`.
- Use `noctis fix file.noct` to add missing `needs`/`fails` clauses, then read the diff.
- Tests are `test "name" { assert(cond) }` blocks. Run `noctis test`.
- Imports: `import "other.noct"` relative to the file. No namespaces.
- C interop: `extern "C" fn c_fn(a: i64) -> i64` with no body, link with `--link helper.c`.
  Only `i64`, `f64`, `bool`, `cstr`, `void` cross the boundary; `str` converts to `cstr`.
- Do not use interfaces, generics, maps, JSON, HTTP, regex, SQLite, or game helpers.
  They are not in 0.1.

## Common diagnostics

| Code | Meaning | Fix |
|---|---|---|
| E020 | Duplicate declaration | Rename one, or remove the duplicate |
| E030/E031 | Type mismatch | Match the types or convert with `str()`, `int()`, `float()` |
| E036 | Unknown name | Declare it or import the file that declares it |
| E040 | Missing effect | Add `needs <Effect>` to the strict function header, or run `noctis fix` |
| E041 | Missing failure or unwritten `fail` | Add `fails <Name>` to the strict header |
| E050 | Use after `move` | Use the value before `move`, or do not move it |
| E051 | Assign to `const` | Remove the second assignment or use `let` |
| E060/E061 | Missing import or import cycle | Fix the path or break the cycle |
| E090 | Outside the WebAssembly playground subset | Run with the native compiler |
| E095 | Bad C ABI type | Use `i64`, `f64`, `bool`, `cstr`, or `void` |
| E097/E098 | Unsupported operator token or unsupported keyword | This feature is not in 0.1 |
| E150 | Operator or property has the wrong shape | A binary operator needs one typed operand; a property needs a get for reading and a set for assignment |

`noctis explain <code>` prints details and an example.

## Limits to state honestly

- No rustc or Blood is assumed. Do not claim Blood compatibility or Rust benchmark numbers.
- The collector is conservative and the CLI builds at `-O0` by default. `--opt 2` is for
  allocation-light programs and benchmarks.
- A `fail` stops the program; there are no recoverable error values.
- The playground supports only functions, numbers, bools, str values, print, arithmetic,
  comparisons, `if`/`while`/`for`, and calls.
- Never claim measured speed without running `node benchmarks/run.mjs` and reading the output.

## Reference files

- `docs/spec.md`: language rules and diagnostics.
- `docs/architecture.md`: compiler pipeline, caches, and benchmark method.
- `docs/roadmap.md`: what works, what is partial, and what is not started.
- `examples/`: runnable programs for plain style, strict style, classes, lists, C interop.
