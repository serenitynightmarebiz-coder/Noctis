# Noctis 0.1 architecture

## Pipeline

```text
.noct source
  -> lexer + parser (compiler/src/parser.ts, brand.ts)
  -> project loader (compiler/src/project.ts)       imports, cycles, duplicates
  -> type checker (compiler/src/types.ts, sema.ts)  inference, effects, fails, move, const, lint
  -> C backend (compiler/src/codegen_c.ts + runtime_c.ts) -> gcc/g++ -> native binary
  -> WebAssembly backend (compiler/src/codegen_wasm.ts)  -> .wasm (browser playground)
```

`compiler/src/index.ts` exposes `compile(source, { target, testMode, lint })`. The command line
tool is `compiler/src/cli.ts`, bundled to `compiler/dist/noctis.mjs` by esbuild. The site imports
the compiler source directly so the playground uses the same parser and checker.

The C backend turns classes into structs with a vtable pointer, flattens inherited fields, and
emits a `main` wrapper that initialises the runtime and calls the user `main`. The runtime holds
the collector, dynamic string and list types (`NStr`, `NList`), printing, file, environment,
time, random, and math helpers.

The WebAssembly backend writes the binary by hand: a type section, imports from `env`
(`print_i64`, `print_f64`, `print_bool`, `print_str`, `print_nl`, `print_space`), functions,
a memory with string data, and a `main` export. The playground runs the module in a Blob Web
Worker and stops it after 3 seconds.

## Caches

- `noctis check` writes `.noctis/cache.json` with a hash of each file list and content. When the
  hash matches, the file is reported up to date without parsing. `--no-cache` ignores it.
- `noctis test` hashes each test block with every declaration name it references (transitively
  through the AST identifier scan) and caches a compiled test binary under
  `.noctis/bin/tests-<hash>`. Unchanged tests are skipped; when only one function changes, only
  the tests that depend on it run. `--force` reruns everything.

These caches are plain JSON and files inside the project. Nothing is written elsewhere.

## Tests

- `compiler/test/compiler.test.mjs` runs with `node --test` after `npm run build:compiler`. It
  covers the parser, checker diagnostics, C backend, examples, C interop, CLI commands, caches,
  WebAssembly output (through `scripts/wasm-run-smoke.mjs`), and the collector stress mode.
  Last run: 28 pass, 0 fail.
- `site/tests/site.spec.ts` is the Playwright spec for the website. It needs a working Chromium
  with system libraries (`npx playwright install --with-deps chromium`).

## Benchmarks

`benchmarks/run.mjs` compiles each benchmark with `noctis build --opt 2` and `gcc -O2`, runs
one warm-up pass, then timed passes, and writes `benchmarks/results.json`, `RESULTS.md`, and the
table imported by the website. Rust is compiled with `rustc -O` only when rustc is present.
Missing tools are recorded as not run; numbers are never estimated.

## Known design limits

- The collector scans the C stack conservatively. Optimisation levels above `-O0` are not
  covered by the GC stress test except through the sieve benchmark.
- The WebAssembly backend re-implements code generation for a subset instead of sharing the C
  backend. Bugs can differ between the two backends.
- The checker supports only the 0.1 subset; the parser rejects declarations it does not model.
