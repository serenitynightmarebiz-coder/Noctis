# The `noctis` command

One command does everything. This page lists each subcommand with real output
from Noctis 0.1.0 on Linux x86-64. Run `noctis` in a terminal with no file name
for the REPL.

```text
noctis --version
noctis new <name> [--template cli|game|web]
noctis check [files] [--json] [--lint] [--no-cache]
noctis test [files] [--json] [--force] [--no-cache]
noctis build <file> [-o out] [--emit c] [--target c|wasm] [--opt 0-3] [--lib] [--link file.c]
noctis run <file> [-- args...]
noctis fmt [files] [--check]
noctis lint [files]
noctis fix [files]
noctis doc [files]
noctis explain <code>
noctis guide
noctis migrate
noctis                          # REPL
```

A file name can be a `.noct` file or a folder. With no file name, `check`,
`test`, `lint`, `fix` and `doc` use the current folder.

## `--version`

```text
Noctis 0.1.0 (edition 2027)
```

## `new`

Creates a small project with a `main.noct` and a `README.md`.

```text
$ noctis new demo --template cli
created demo/main.noct (cli template)
run it with: cd demo && noctis run main.noct
```

Templates: `cli` (default), `game`, `web`.

## `check`

Type checks and reports errors with file, line, column, error code and a
`help:` line when a fix is known. Results are cached in `.noctis/`, so a
second run with no changes is almost instant.

```text
$ noctis check main.noct
ok   main.noct (5.9 ms)
$ noctis check main.noct
ok   main.noct (up to date, 1.5 ms)
```

With an error:

```text
$ noctis check needfix.noct
fail needfix.noct (4.3 ms, 1 error)
needfix.noct:4:10: error E040: `hi` calls `print`, which needs `Console`, but `hi` does not declare `needs Console`.
  help: Add `needs Console` to the header of `hi`.
```

Flags:

- `--json`: machine-readable result. Example for a clean file:

  ```json
  {
    "ok": true,
    "files": [
      {
        "file": "needfix.noct",
        "ok": true,
        "cached": true,
        "timeMs": 1.063279999999999,
        "diagnostics": []
      }
    ]
  }
  ```

- `--lint`: also run the lint checks.
- `--no-cache`: ignore and do not reuse saved results.

## `test`

Runs every `test "name" { ... }` block. Each test's result is stored with a
hash of the code it depends on, so changing one function reruns only the tests
that call it. `--force` reruns all, `--no-cache` ignores the stored state,
`--json` gives machine-readable output.

```text
$ noctis test main.noct
pass - arithmetic works (4.0 ms)

1 passed, 0 failed, 0 skipped in 172.2 ms (test binary built in 151.7 ms)
```

## `run`

Builds and runs a file in one step. Arguments after `--` reach the program
through `std.cli.args()`.

```text
$ noctis run main.noct
hello from demo
```

## `build`

Compiles to a native binary, named after the file unless you pass `-o`.

```text
$ noctis build main.noct -o out_bin
built out_bin (C backend)
$ ./out_bin
hello from demo
```

Flags:

- `-o <path>`: output file name.
- `--opt 0-3`: gcc optimisation level. Default is 0. Use `--opt 2` for release
  builds and benchmarks.
- `--emit c`: write the generated C instead of building.
- `--emit llvm`: write LLVM IR text instead of building. The LLVM path covers scalars, text
  (`print`/`println`, `len`, `str(x)`, literals, `+` joins, `==`/`!=`), and lists of
  `i64`/`f64`/`bool`/`str` (index read and write, `push`, `pop`, `len`, `for x in list`).
  Other features give E160. Text and list helpers come from a small C runtime shim
  (`compiler/src/runtime_llvm.ts`) that `build` compiles and links with the module.
- `--emit ir`: write the typed IR as text instead of building.
- `--target llvm`: force the LLVM path. If `clang` and `llc` are both missing it prints
  `noctis: LLVM tools (clang or llc) are not installed; the LLVM path needs one of them`
  and exits 1. If the program uses an unsupported feature it prints E160 and exits 1.
- `--target c`: force the C backend. Default `build` uses the LLVM path when `clang` or `llc`
  exists and the program lowers; otherwise it falls back to C. The `built` line names the
  backend (`C backend` or `LLVM backend`).
- `--target wasm`: write a WebAssembly module for the supported subset.

  ```text
  $ noctis build main.noct --target wasm -o m.wasm
  built m.wasm (203 bytes)
  ```

- `--lib`: build a library with no `main`, for C callers of `export fn`.
- `--link file.c`: compile and link a C (or `.cpp`, `.cc`) file with the
  program.

## `fmt`

Checks or rewrites spacing. In 0.1 it only trims whitespace.

```text
$ noctis fmt --check main.noct
all files are formatted
```

Without `--check` it rewrites files in place.

## `lint`

Runs checks for common mistakes. Clean files print `ok`.

```text
$ noctis lint main.noct
ok   main.noct (7.3 ms)
```

## `fix`

Applies safe fixes for known errors, then checks the result again. Here it
added the missing effect to a typed function:

```text
$ noctis fix needfix.noct
fixed needfix.noct: added needs Console to hi

1 fix applied. Checking again:
ok   needfix.noct (2.8 ms)
```

The file after the fix:

```noctis
needs Console

fn hi() -> void needs Console {
    print("x")
}

main {
    hi()
}
```

## `doc`

Writes an agent-readable map of the codebase to `.noctis/codebase.md`.

```text
$ noctis doc main.noct
wrote .noctis/codebase.md (1 files, 1 functions, 0 types, 1 tests)
```

## `explain`

Explains one diagnostic code with a short example and fix.

```text
$ noctis explain E030
E030: A value has the wrong type for this place.

Example: `let n: i64 = "text"`.
Fix: the help line names a conversion when one exists, such as `int(text)` or `str(n)`.
```

## `guide`

Prints the built-in user guide: plain and typed styles, functions, types,
effects, failures, lists, classes, tests, C interop, and the command list.

## `migrate`

Reports the supported editions. This build has no rewrite rules yet and no `--to`
option; see `docs/limits.md`.

```text
$ noctis migrate
Noctis 0.1.0 supports editions 0.1 and 0.2. This build has no migrate rewrite rules yet; see docs/limits.md.
```

## REPL

Run `noctis` with no arguments to start a line-by-line evaluator. It keeps
workspace across lines but does not keep variables between lines.

## Not implemented yet

`debug`, `profile`, `tune`, `bind` and `lsp` print that they are not
implemented in 0.1 and exit with code 2.
