# Blood speed review

Source read: `anomalyco/blood`, branch `dev`, commit `bb5edd9` (scratch clone at `/tmp/blood`).
Benchmark harness read: `anomalyco/blood-benchmarks`, commit `3834e19` (`/tmp/blood-benchmarks`).
Blood binary used for the measured runs: `blood 0.0.30 (#b47e811c, store vintage #0a10e4f8)`.
Line numbers below are from that checkout. Each point says what the code does, and where the
claim and the code differ.

## 1. `--release` compiles with clang `-O3`

- `compiler/emit/cc/flags.blood:228-239`: `purpose .Release` builds `["-O3"]` and adds the LTO
  flag from `lto_clang_flag(lto)`; `.Test` and `.Dev` use `["-O0", "-gline-tables-only"]`.
- `compiler/emit/native/flags.blood:53-66`: the native C flag path prepends `-O3` for Release
  and `-O0` for Dev/Test unless the manifest `c_flags` already names an `-O...` flag.
- `compiler/emit/emit_ir.blood:263`: Release sets `portable_opt = Some(OptLevel.O3)` for the
  in-process LLVM emission path.
- `compiler/drive_core/link_policy.blood:362-372`: `OptLevel` is `O0, O1, O2, O3, Os, Oz` and
  `opt_level_clang_flag` maps `O3` to `-O3`.
- Verified: the claim "plain `--release` uses LLVM `-O3`" matches the code.

## 2. ThinLTO

- `compiler/drive_core/link_policy.blood:250`: `pub enum LtoMode { Off, Thin, Full }`.
- `compiler/drive_core/link_policy.blood:304-311`: `lto_clang_flag` maps `Thin` to
  `-flto=thin`, `Full` to `-flto=full`, `Off` to none.
- `compiler/drive_core/link_policy.blood:258-264`: `lto_mode_from(BLOOD_LTO, BLOOD_NO_LTO)`;
  `--lto` is parsed in `compiler/drive/cli_parse.blood:96` (`--lto off|thin|full`) and
  `--lto` with `--dev` is refused at `compiler/drive/cli_parse.blood:667-668`.
- `compiler/drive_core/link_policy.blood:284-289`: `lto_mode_for` uses an explicit `--lto` or
  `BLOOD_LTO` when given, otherwise **only** a Release `--cdylib` on ELF/Mach-O defaults to
  `Thin`; all other Release builds stay `Off`.
- Difference from the claim: `--lto=thin` is opt-in for normal executables. It is not on by
  default for `--release` executables. Our port and benchmark runs pass `--lto=thin`
  explicitly.
- `docs/guide/perf.md:37`: says `--lto thin` on Linux needs `ld.lld`. That is why
  `.github/workflows/llvm-check.yml` installs `lld` for the Noctis ThinLTO case.

## 3. Whole-module compilation

- `compiler/emit/shard/plan/buckets.blood:15-18`: Test and Release emit one module up to a
  single-shard limit, then split starting at 4 shards; Dev starts at 32 shards.
- `compiler/emit/shard/plan.blood:14-21`: `EMIT_FN_RELEASE_SINGLE_SHARD_MAX = 600`,
  `EMIT_FN_UNITS_PER_SHARD = 96`; Test max is 96 units, test units per shard 64.
- `compiler/llvm/llvm_rt_prelude.blood:181-185`: comment "The whole module (b5164)" describes
  the one-module emission order (head, runtime declarations, bodies, entry, helpers,
  attributes, metadata).
- Difference from the claim: "whole-module so functions inline across the crate" is true for
  programs up to the single-shard limit (600 units for Release). Very large programs are
  sharded into 4 or more modules, so it is not always one module. Our four benchmarks and the
  three ported tasks are single-module for both compilers.

## 4. Bounds checks removed before LLVM

- `compiler/prove/README.md:5-8`: `compiler/prove` is a certificate-checking verifier with
  numeric abstract interpretation; it discharges provable bounds, overflow and ownership
  checks.
- `compiler/prove/README.md:24-26`: unproved `Proved` claims fail in `Mode.Check`; `Mode.Infer`
  upgrades feasible checks and skips infeasible subtrees.
- `compiler/prove/README.md:47-49`: no `assume` op, no `--unproved`/`--no-prove` flag, and no
  SMT solver in the prover or CI. The prover is pure Blood.
- `compiler/prove/domain/check.blood:427-431` (`vb_bounds`): `Bounds.Checked` becomes
  `Bounds.Proved` only when `mode is Mode.Infer && ok`; a claimed `Proved` that fails is
  `ProofInvalid`.
- `compiler/llvm/buf.blood:233-234`: `emit_buf_slice_bounds` returns at once when
  `bounds is Bounds.Proved`, so no compare/trap IR is emitted.
- `docs/guide/perf.md:13`: `blood profile ENTRY --prove` counts checks before LLVM; `--prove`
  is a `profile` option, not a codegen switch.
- Difference from the claim: the prover is an abstract-domain pass over BIR, not an SMT
  solver. I did not find loop-hoisting logic in the reviewed files; the code I read removes
  proven checks, it does not move remaining checks out of loops.

## 5. Escape analysis and stack homes

- `compiler/llvm/home.blood:3-8`: forward walk assigns homes to slots; the entry `alloca` is
  always a sound fallback.
- `compiler/llvm/home.blood:56-70`: `SlotHome` has `Own` (own entry `alloca`), `SretOut`,
  `Join`, `BorrowPtr`, `Staged` (backed by an immutable baked constant global, no `alloca`),
  and `Dead` (no entry `alloca`).
- `compiler/own/check.blood:21-31`: `EscapeSink` classifies where an escaped loan went
  (`Return`, `ScopeEnd { may_borrow }`, `OwnedTake`, `Other`).
- `compiler/own/check/calls.blood:635`: a view that escapes a call is reported as
  `blood.Code.ViewEscapes`.
- `docs/guide/ownership.md:3,6,37`: no hidden reference counting; `.clone()` copies;
  `Shared<T>`, `Channel<T>`/`Sink<T>` use atomics; ordinary values are uniquely owned.
- Verified with nuance: values that do not escape stay in entry allocas / registers via the
  home plan; "no refcounts" holds for ordinary values, while `Shared`/`Channel`/`Sink` do use
  an atomic refcount (`compiler/llvm/llvm_type_glue.blood:581-582`).

## 6. No garbage collector

- `docs/guide/ownership.md:37,42`: no hidden reference counts or copy-on-write; `linear`
  values release once; `defer`/`errdefer` unwind in reverse.
- Drop glue is emitted per type: `compiler/llvm/llvm_type_glue.blood:1-2` (retain, drop, COW,
  cell disposers, closure thunks, slice drops); `:448` emits `__blood_drop_<tag>` with
  `alwaysinline`; `:637` names `GlueOp.Retain`/`GlueOp.Drop`.
- Search for `mark-sweep` / `garbage collector` in `compiler/llvm` and `compiler/own` found no
  tracing collector. Blood has no GC checks in loops; ownership and drop glue replace them.
  This is a real difference from Noctis's C backend (mark-sweep collector).

## 7. Inlining

- `compiler/llvm/calls.blood:1100-1104`: `CallInlineAttr.Always` emits the LLVM call suffix
  `alwaysinline`; `Normal` emits no suffix.
- `docs/guide/perf.md:49`: `@inline` is a hint, `@inline(always)` forces, `@inline(never)`
  keeps a helper out of line.
- `compiler/llvm/llvm_rt_prelude.blood:181-185`: runtime and bodies live in the same module,
  so LLVM can inline across them at `-O3`.

## 8. ABI naming

- `compiler/llvm/abi.blood:5`: `pub const FN_SYMBOL_PREFIX: str = "@blood$$"`.
- `compiler/llvm/abi.blood:1`: the file is the LLVM rendering of the shared `FnAbi` (symbols,
  types, attributes, typedefs).

## 9. Blood benchmark claims

The website numbers (2.37x faster than ripgrep on 50 MB regex, 15x faster than jq on 15 MB
JSON, 1.42x faster than simdjson, 1.38x faster than libdeflate, 1.40x faster than fast_float)
are **not verified** here. I read the harness and task sources in
`/tmp/blood-benchmarks/benches/{json,regex,float-url}` (their `run.sh` downloads pinned
corpora and builds the rivals) but did not run those full corpora. What I did measure is our
own ported tasks in section 11 below, with the Blood binary built from that source.

## 10. What Noctis adopted

| Blood point (file:line) | Noctis before | Noctis change | After (measured or checked) |
|---|---|---|---|
| Inline IR / `alwaysinline` (`compiler/llvm/calls.blood:1100-1104`) | Text, print/list helpers were calls into a C runtime shim | `compiler/src/runtime_llvm.ts` is now only failure exits + `main`. Text and list operations are inline IR; helpers are `define internal ... #0` with `attributes #0 = { alwaysinline }` in the same module; string literals are static globals (no allocation) | IR tests: no `@n_str_lit`, `@n_str_len`, `@n_list_len`, `@n_list_get_i`, `@n_list_push_i`; `alwaysinline` present. Output matches C on a list/text/mixed program |
| `-O3` (`flags.blood:234-236`) | C default `-O0`, LLVM had no default `-O3` | C default is `gcc -O2`; LLVM default is `clang -O3`; `--opt` overrides both | LLVM -O3 vs C -O2: sieve 0.76x/0.81x, sieve_prealloc 0.68x/0.63x; sum 1.06x/1.10x; fib 1.12x/1.25x (x = LLVM/C; below 1 means LLVM is faster) |
| `-O3` + ThinLTO (`link_policy.blood:304-311`) | none | `--lto thin` adds `-flto=thin -fuse-ld=lld`; `--lto off` default | Builds and runs in tests. On our four single-module benchmarks ThinLTO was not faster than plain `-O3` (see `benchmarks/RESULTS.md`); it is a separate column |
| Bounds proof (`compiler/prove/domain/check.blood:427-431`, `compiler/llvm/buf.blood:233-234`) | Every list index read/write and every `pop` emitted a check | `for x in xs` loads elements unchecked after checking the list length; `for i in 0..len(xs)` proves `i` in range when the body has no call that can change the list and does not assign `i`, and skips index checks inside that body; `i % k` and `i / k` for non-negative loop counters use `urem`/`udiv`; `+ - *` carry `nsw` | Emitted IR check: safe loop has 0 `call void @n_list_oob_fail`; a loop whose body calls `xs.push(0)` keeps 1; a plain `xs[1]` keeps 1; `0 - 7 % 3` still uses `srem`/`sdiv` |
| Whole module (`buckets.blood:15-18`) | LLVM module is one module per program | Already one module; helpers now live in it, so this was the fix for the shim-call loss | Same as row 1 |
| Escape/stack homes, no GC (`home.blood:56-70`, `ownership.md:37`) | Noctis C backend uses a mark-sweep collector; LLVM uses malloc without free | Not adopted. Noctis has no ownership/linear types or drop glue; LLVM path still leaks by design | Recorded in `docs/limits.md`; this is why Blood's JSON can use a DOM and Noctis cannot |

Before/after notes:
- Earlier recorded state (docs and README before this change): "LLVM was slower on all four
  benchmarks", with sieve_prealloc worst because list access went through shim calls.
- After: LLVM beats C on sieve and sieve_prealloc, and loses on fib and sum (ratios above).
  ThinLTO was measured separately and did not beat plain `-O3` here (e.g. sieve_prealloc
  31.81 / 43.94 ms thin vs 25.81 / 27.86 ms `-O3` in the final run).
- `noctis run` cache (not from Blood; requested work): before, every run rebuilt. Measured
  this turn on the same VM, 10 runs, external wall clock: hello cold 516.8 / 584.0 ms (min /
  median) vs cached 311.8 / 325.9 ms; fib cold 675.0 / 725.2 ms vs cached 379.2 / 407.4 ms.
  Node startup is about 300 ms on this VM, so the cached run is mostly `node`.
  Key: source content hash + entry + backend + opt + lto + compiler/tool version + linked
  files; cache lives in `.noctis/run-cache/`; a hit executes the cached binary directly.

## 11. Ported Blood tasks (measured)

Sources in `benchmarks/src/ported/`. Same output verified for every pair. 10 timed runs, one
untimed run, external wall clock around the whole process; values are min / median ms.

| Task | Noctis C --opt 2 | Noctis C --opt 3 | Noctis LLVM | Blood --release | Blood --release --lto=thin |
|---|---|---|---|---|---|
| JSON filter, 3000 keys, 35,671 bytes | 2.38 / 2.77 | 2.42 / 2.83 | E160 (`std.fs.read`) | 3.27 / 3.75 | 3.09 / 3.49 |
| Regex search, 2000 lines, same pattern each call | 2.04 / 2.21 | 1.97 / 2.21 | E160 (`std.regex.is_match`) | 3.77 / 3.91 | 3.36 / 3.79 |
| Float parser, 2,000,000 parses | 13 / 14 | 13 / 13 | E160 (`float`) | 22.22 / 23.1 | 22.36 / 22.95 |

After the 2027-01-02 changes (C backend), measured again on the same machine, Noctis C is
faster than Blood on all three tasks: JSON 0.73x best / 0.74x median, regex 0.54x / 0.57x,
float 0.59x / 0.61x.
- JSON: `std.json` now builds a one-pass cache of the top-level object (key and value slices
  plus a hash table) when the text changes, so repeated `keys()` / `get_i64()` calls do not
  rescan the text. `std.json.Doc` still does not exist as a user-visible tree type.
- Regex: compiled POSIX patterns are cached (16 slots, oldest replaced), and literal
  patterns use `strstr`. There is still no compiled-pattern value in the language.
- Float: exact fast decimal parser with `strtod` only as a fallback for hard input.
- The LLVM backend cannot build any of the three tasks yet: `std.fs.read`,
  `std.regex.is_match`, and `float` report E160 and fall back to C.
