# Contributing to Noctis

Thanks for your interest. This file explains how to build, test, and change
the project. For small tasks, see `good-first-issues.md`.

By contributing you agree that your work is released under the MIT License
in `LICENSE`. All participants follow `CODE_OF_CONDUCT.md`.

## What the project is

Noctis 0.1 is a small systems language that keeps two styles in one file:

- Plain style: untyped functions and a managed heap. Beginners do not write
  types or manage memory.
- Strict style: `fn` functions declare types, effects (`needs`), and failures
  (`fails`). `move` and `const` are checked.

The compiler is in TypeScript. It writes C and calls gcc. A separate backend
writes WebAssembly for the browser playground. The site is in `site/`.

Keep this split in every change. Do not make plain code require types or
effect lists. Do not remove expert controls to simplify the checker.

## Set up

You need Node 20 or newer and gcc. The tested setup is Linux with Node 24 and
gcc 13.

```sh
npm install
npm run build:compiler
node compiler/dist/noctis.mjs run examples/hello.noct
```

## Test the compiler

```sh
npm test
```

This builds the compiler with esbuild, then runs `compiler/test/compiler.test.mjs`
with `node --test`. The last run on the build machine was 28 pass, 0 fail. The
tests run the real CLI and gcc, the WebAssembly backend in Node, C interop, the
caches, and the collector stress mode.

To run one test after a build:

```sh
node --test --test-name-pattern "beginner sample runs" compiler/test/compiler.test.mjs
```

Other checks:

```sh
node compiler/dist/noctis.mjs test examples/project
node scripts/wasm-run-smoke.mjs
node benchmarks/run.mjs        # overwrites benchmarks/results.json and RESULTS.md
```

`benchmarks/run.mjs` measures only what it runs. Rust benchmarks run only where
`rustc` exists. Never write Rust or Blood numbers into the docs unless the
script printed them.

## Run the site

```sh
cd site
npm install
npm run dev            # http://localhost:3000
npm run build          # tsc -b && vite build, output in site/dist
npx astryx theme build src/theme.ts
npx astryx doctor --built dist
npm test               # Playwright spec, 6 tests
```

The Playwright spec needs Chromium and its system libraries:

```sh
npx playwright install --with-deps chromium
```

`--with-deps` needs root (sudo). On a machine without root and without the
browser libraries, copy the needed Debian libraries (X11, glib, NSS, fontconfig,
and DejaVu fonts) to a local folder and run Playwright with `LD_LIBRARY_PATH`
and `FONTCONFIG_FILE` pointing at it. That is how the spec was run on the build
machine, where it passed 6 of 6 against the dev server.

The deploy manifest is `freebuff-site.json`. It serves `site/worker.mjs` and
`site/dist` as a single-page app. Run `npm run build` in `site/` before you
deploy so `site/dist` matches the source.

## The bar for a pull request

- One focused change. Explain what it does and why in the first sentence.
- New behavior needs a test that fails before the change and passes after it.
  Bug fixes need a test that reproduces the bug.
- Run `npm test` at the root. If you touched `site/`, also run `npm run build`
  and `npx astryx doctor --built dist` in `site/`, and run the Playwright spec
  when a browser is available.
- Do not claim a feature works unless a test shows it. Do not claim speed
  without a fresh measurement from `benchmarks/run.mjs`.
- Update the status lists when a feature moves: `README.md`, `docs/roadmap.md`,
  the Roadmap page in `site/src/pages/Roadmap.tsx`, and the matching docs page
  in `site/src/pages/Docs.tsx`.
- Language changes (new syntax, new types, changed checks) need an issue that
  agrees on the design first. Keep the beginner and expert styles intact.
- Blood compatibility, C++ linking, Windows, and macOS are untested. Keep them
  marked untested until a test covers them.

## Code style

- TypeScript in `compiler/src/` and `site/src/`: 2-space indentation, double
  quotes, semicolons, `const` by default, small functions with clear names.
- No new runtime dependency unless the existing code cannot do the job.
- Keep the compiler usable offline: the CLI and `noctis guide` must not need
  the network or call an AI service.
- Noctis code in `examples/` and `benchmarks/src/`: 4-space indentation.
- Comments should say why, not what. Match the surrounding file.
- Commit messages: a short imperative first line, for example
  "Add map literals to the checker". Add a body when the reason is not clear.

## Add an example

1. Create `examples/<name>.noct`. Keep it short and runnable.
2. Run it: `node compiler/dist/noctis.mjs run examples/<name>.noct`.
3. Add a test in `compiler/test/compiler.test.mjs` that runs the file and
   checks the exit status and output. See the existing tests for the pattern
   or read `examples/<name>.noct` with `cli(["run", path])`.
4. If the example shows a new language feature, add it to the feature table in
   `README.md`.
5. Run `npm test`.

## Add a test

`compiler/test/compiler.test.mjs` has helpers at the top:

- `cli(args, opts)` runs `compiler/dist/noctis.mjs` with optional `cwd`, `env`,
  and stdin.
- `tmp()` makes a temporary folder.
- `write(dir, name, src)` writes a source file and creates parent folders.
- `runProgram(dir, name, src, extra)` runs a program with `noctis run`.
- `codesOf(source)` returns the checker diagnostics for a source string.
- `runWasm(source)` compiles to WebAssembly and runs it in Node.

A test creates its own temp folder and removes it with
`rmSync(dir, { recursive: true, force: true })`. Assert the exit status and the
exact output. For error cases, assert the diagnostic code and line. Do not call
the network, read files outside the temp folder, or depend on the machine's
clock beyond a loose check.

## Project layout

```text
compiler/src/      parser, checker, C backend, runtime C, WASM backend, CLI
compiler/test/     Node test suite
examples/          runnable programs and the incremental project demo
benchmarks/        runner, sources, results.json, RESULTS.md
docs/              spec.md, architecture.md, roadmap.md
site/              Astryx + Vite website and the Playwright spec
scripts/           compiler build, WASM smoke test, install.sh
skills/noctis/     agent skill file
```

## Questions

Open an issue with the smallest program that shows the problem and the output
you got. For security or conduct reports, use the private contact listed in
`CODE_OF_CONDUCT.md`.
