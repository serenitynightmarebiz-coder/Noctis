# The `noctis` command

One command does everything. This page lists each subcommand with real output
from Noctis 0.1.0 on Linux x86-64. Run `noctis` in a terminal with no file name
for the REPL.

```text
noctis --version
noctis new <name> [--template cli|game|web]
noctis check [files] [--json] [--lint] [--no-cache]
noctis test [files] [--json] [--force] [--no-cache]
noctis build <file> [-o out] [--emit c|llvm|ir] [--target c|wasm|llvm] [--opt 0-3] [--lto off|thin] [--lib] [--link file.c]
noctis run <file> [-- args...]
noctis fmt [files] [--check]
noctis lint [files]
noctis fix [files]
noctis doc [files]
noctis explain <code>
noctis guide
noctis migrate [file] [--to 0.1|0.2]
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
through `std.cli.args()`. The built binary is cached in `.noctis/run-cache/`, keyed
by source content, entry file, backend, `--opt`, `--lto`, compiler/tool versions and
linked files. A cache hit runs the stored binary directly. Delete the folder to clear it.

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
- `--opt 0-3`: optimisation level. C builds default to gcc `-O2`; LLVM builds default to
  clang `-O3`. Use `--opt 2` and `--opt 3` to compare.
- `--lto off|thin`: LLVM path only. `thin` adds `-flto=thin` and links with `ld.lld`;
  `off` is the default. The value `full` is refused with exit code 2.
- `--emit c`: write the generated C instead of building.
- `--emit llvm`: write LLVM IR text instead of building. The LLVM path covers scalars, text
  (`print`/`println`, `len`, `str(x)`, literals, `+` joins, `==`/`!=`), and lists of
  `i64`/`f64`/`bool`/`str` (index read and write, `push`, `pop`, `len`, `for x in list`).
  Other features give E160. Text and list operations are inline IR; helpers are
  `alwaysinline` functions in the same module; string literals are static globals. The C shim
  in `compiler/src/runtime_llvm.ts` holds only failure exits and `main`.
- Bounds checks: `for x in list` checks the list length once per loop and loads elements
  unchecked. `for i in 0..len(xs)` removes index checks in its body when the body does not
  assign `i` and calls nothing that can change the list length. Other index reads/writes keep
  an inline check; checks are not hoisted out of general loops.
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

`noctis migrate <file>` reports the language features and builtin/stdlib calls the file
uses and which edition each needs. It does not change the file.

`noctis migrate <file> --to <edition>` rewrites the file toward edition `0.1` or `0.2`,
saves the original to `<file>.bak`, and runs `check` and `test` on the result. `--to` takes
`0.1` or `0.2`; any other value exits 2. The rewrite rules live in one table per edition
pair in `compiler/src/migrate.ts` (`REWRITE_RULES`).

- Down to `0.1`: pins `edition 0.1`. Lowers each property to `get_<name>` and `set_<name>`
  methods and rewrites reads and writes. Lowers overloaded operators to plain method calls
  (`op_add`, `op_sub`, `op_mul`, `op_div`, `op_mod`, `op_eq`, `op_ne`, `op_lt`, `op_le`,
  `op_gt`, `op_ge`). The program keeps the same output.
- Up to `0.2`: pins `edition 0.2` and rewrites `fail "text"` to a named failure (`fail Name`,
  with `fails Name` added to the function header). The name comes from the message text, so
  the stderr text changes; each such spot is marked unsure in the code and in the report.
- Unsure spots are still rewritten. Each gets a `// migrate (unsure): ...` comment in the code
  and a line in the report.
- A feature that cannot be lowered is left as it is and listed with its line. For example, a
  `fail` with a non-literal message is listed and not changed.
- `migrate` always warns that the result may not be trusted, tells you to review the diff or
  the backup and run your own tests, and states that a passing check or test run is not proof
  that the program still does what it did.

```text
$ noctis migrate props.noct
File: props.noct
Edition: no directive; default edition 0.2
Features used:
  structs: 1 (needs Noctis 0.1.0 (edition 0.1 and 0.2))
  properties: 1 (needs Noctis 0.1.0 (edition 0.1 and 0.2))
  property get blocks: 1 (needs Noctis 0.1.0 (edition 0.1 and 0.2))
  property set blocks: 1 (needs Noctis 0.1.0 (edition 0.1 and 0.2))
  functions: 1 (needs Noctis 0.1.0 (edition 0.1 and 0.2))
  struct values: 1 (needs Noctis 0.1.0 (edition 0.1 and 0.2))
  property reads: 2 (needs Noctis 0.1.0 (edition 0.1 and 0.2))
Builtin and stdlib calls: print
Compatibility: every feature used is available in editions 0.1 and 0.2 (Noctis 0.1.0). No unsupported future feature found.
Rewrite: run `noctis migrate props.noct --to 0.1` or `--to 0.2`.
```

`--to 0.1` on a copy of `examples/properties.noct` prints (shortened):

```text
$ noctis migrate props.noct --to 0.1
Rewriting props.noct toward edition 0.1 (from 0.2 default).
...
Changes (4):
  line 1: edition directive added: `` -> `edition 0.1`
  line 3: property `value` on `Counter` to get/set methods: ...
  line 7: property write `value` to `set_value` call: `c.value = 5` -> `c.set_value(5)`
  line 8: property read `value` to `get_value` call: `c.value` -> `c.get_value()`

Unsure spots: none.
Cannot be lowered: none.

WARNING: migrated code may not be trusted as it is. ...
Review the diff (git diff) or the backup (props.noct.bak), and run your own tests and checks. ...

Wrote props.noct. Backup: props.noct.bak.
check: ok
test: ok (no tests in this file)
```

With no file name, `noctis migrate` prints the supported editions and the usage line:

```text
$ noctis migrate
Noctis 0.1.0 supports editions 0.1 and 0.2.
Usage: noctis migrate <file> [--to 0.1|0.2]
Without --to, it reports the features the file uses and the edition they need.
With --to, it rewrites the file and then runs check and test.
```

## REPL

Run `noctis` with no arguments to start a line-by-line evaluator. It keeps
workspace across lines but does not keep variables between lines.

## Not implemented yet

`debug`, `profile`, `tune`, `bind` and `lsp` print that they are not
implemented in 0.1 and exit with code 2.
