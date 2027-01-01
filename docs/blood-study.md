# Blood study: what makes Blood fast, and what Noctis can use

Blood was cloned outside this repository at commit `50e726d`
(`https://github.com/anomalyco/blood`) for reading only. No Blood source was
copied or vendored. Blood could not be built or run on this machine (no Rust,
Clang or LLVM toolchain is installed), so this study makes no measured
Blood-versus-Noctis claim. Every number in `benchmarks/results.json` is a real
run of the Noctis and C programs on this machine.

Each item lists the Blood file it was read in and a decision for Noctis:
**now** (done in this change), **later** (useful, not yet), or **never** (not a
fit for Noctis).

| # | Technique | Blood evidence | Noctis decision |
|---|---|---|---|
| 1 | Ownership and views without lifetimes or reference counting | `docs/guide/ownership.md`; `compiler/own/check.blood` | **Now** for the manual subset (raw buffers, `defer`, `unchecked`); full borrow checker **later** |
| 2 | Linear types and `defer` / `errdefer` cleanup on every exit | `docs/guide/ownership.md`; `compiler/own/check.blood` | **Now** for `defer`; linear types **later** |
| 3 | SSA IR and a large toggleable optimizer pipeline | `backend/ir/ssa.blood`; `backend/opt/lib.blood` (`PassToggle`, default bits, `.O1` set) | **Never** as a hand-written optimizer for 0.1; **later** if Noctis leaves the C backend |
| 4 | Function and parameter attributes (`noalias`, `nocapture`, `readonly`, `nonnull`, `sret`, `unique_alloc`) | `backend/docs/ARCHITECTURE.md` | **Later**: emit `restrict` for non-escaping buffer parameters; now the exact GC roots and non-escape release already remove most collector and aliasing work |
| 5 | Headerless 24-byte `buf<T>` with inline small string and `@intrinsic` buffer operations (`reserve`, `try_push`, `clear`) | `std/vec.blood` | **Now** for compact bool storage (1 byte per element) and freeing old storage on grow; `reserve` / fixed-capacity lists **later** |
| 6 | Typed dense arenas and ordinal IDs for compiler data | `std/arena.blood` (`Arena<Id, T>`, `Ordinal`) | **Now** for a per-scope loop arena (reset per iteration, chunk malloc reused); user-facing typed arenas **later** |
| 7 | Pre-register-allocation dead code elimination, peepholes and a direct x64 encoder | `backend/codegen/lib.blood` (`pre_ra_dce`); `backend/x64/` | **Never** for the 0.1 C backend: gcc already does register allocation and peepholes; **later** only for a native backend |
| 8 | LLVM backend by default plus a single-pass TPDE `-O0` emitter | `backend/ll/lib.blood`; `backend/x64/tpde/`; `backend/docs/ARCHITECTURE.md` | **Never** as a dependency of the default build; **later** optional LLVM output |
| 9 | Content-addressed incremental cache keyed by BLAKE3 hashes | `compiler/store_v2/`; `docs/compiler-workflow.md` | **Later** for compiled objects; Noctis already caches `check` results and skips unchanged tests |
| 10 | Selective test listing and running | `docs/compiler-workflow.md` (`blood test --list`) | **Later** (`noctis test` already runs only changed tests in the automated test cache; a `--list` flag is small) |
| 11 | Benchmark discipline: ABBA interleaving, output digests, warmups, RSS/CPU telemetry, regression gates | `bench/README.md`; `apps/bbench/README.md`; `docs/guide/perf.md` | **Now** for repeated runs (10), min/median, output parity checks, in-process timing and a preallocated sieve fairness note; ABBA interleaving, RSS and hardware counters **later** |
| 12 | PGO, LTO, SIMD budgets and per-suite performance targets | `docs/guide/perf.md`; `bench/README.md` | **Later**: add `-flto` and PGO options to `noctis build`; **now** `-O2` is the default so gcc's auto-vectorizer and inliner run |
| 13 | Compile-time `requires` refinements and `@inline(always)` hints | `std/arena.blood` (`check_ordinal_bound`, `narrow_u8`, `@inline(always)`) | **Later**: Noctis has static `fails` checks but no refinement types or inlining attributes |
| 14 | Speculative optimizations gated by a pass toggle list (Inline, Vectorize, SLP, Unroll, IV, Prove, TRE, IfConv, Rotate) | `backend/opt/lib.blood` (`PassToggle.entry`, `Options.enabled`) | **Never** to duplicate all of them; **later** expose a small safe subset as `noctis build` flags |

## What was applied to the sieve gap (Part A)

The measured sieve gap was explained by two causes in the request:
the conservative mark-sweep collector and the `-O0` default. Both are fixed.

1. **Exact pointer information.** The runtime now stores a scan descriptor on
   every heap object: `N_SCAN_NONE` for strings and scalar lists, `N_SCAN_ALL`
   for pointer arrays, and `N_SCAN_DESC` for lists, classes and class
   constructors, with the exact byte offsets of pointer fields emitted by the
   compiler (`ndesc_<Class>`). Every live local, parameter, `self`, struct GC
   field, and list iterator is registered in an explicit root stack with a
   cleanup attribute (`N_ROOT`). The collector never scans the C stack, so
   gcc `-O2` cannot hide pointers from it. A test runs strings, lists, nested
   classes, structs with GC fields, and reassignment churn at `-O0`, `-O2`
   (now the default) and `-O3` with `NOCTIS_GC_STRESS=1` and checks exact
   output plus real collections.
2. **`-O2` by default.** `noctis build` and `noctis run` now pass `-O2` to
   gcc, with `-fno-strict-aliasing` for the root slots. `--opt 0..3` still
   overrides it.
3. **Release without the collector.** A local list initialized with an array
   literal of scalar, bool or enum values that the compiler proves does not
   escape gets an `N_OWNED` cleanup: its buffer and header are freed at scope
   exit, no GC call. Escaping lists (passed where they can be stored or
   returned) stay on the collector.
4. **Per-scope loop arena.** Such non-escaping lists declared in a loop body
   are bump-allocated from an `NArena` that resets each iteration; chunk
   memory is reused, so a loop does not allocate per iteration. The test
   `for i in 0..5000 { let xs = [i, i + 1, i + 2]; ... }` reports
   `allocations=0` and `arena_allocations=10000` (header and one growth per
   iteration), with and without GC stress.
5. **Safe points only where code can allocate.** `n_gc_maybe()` is emitted
   only before statements that can allocate or call code that may allocate,
   computed per function across the call graph. Pure numeric loops (`fib`,
   `sum`) get zero safe points and match C at `-O2`. Safe points stay at
   statement starts, so expression temporaries never need rooting.

## Sieve result and the remaining gap

Measured with `node benchmarks/run.mjs` (10 runs each, gcc 13.3.0, no Rust
installed):

| Sieve variant | Noctis external min / median | C external min / median | Noctis in-process min / median | C in-process min / median |
|---|---|---|---|---|
| growable bool list (single run) | 15.41 / 17.48 ms | 11.65 / 12.90 ms | 7.08 / 7.53 ms | 2.83 / 2.98 ms |
| preallocated storage, 10 rounds | 41.75 / 45.15 ms | 23.34 / 25.73 ms | 32.42 / 37.09 ms | 15.54 / 16.64 ms |

The external gap fell from 42.91 ms vs 16.0 ms (2.68x) to 15.41 ms vs
11.65 ms (1.32x on the minimum). Noctis is still slower than C on the sieve.
The remaining measured gap is inside the loop, not in the collector or the
optimizer: the sieve has no safe-point checks in its marking loops and no
collector calls (one non-escaping list is freed at scope end). It comes from
safe list indexing: every `flags[i]` read and write calls `n_list_check`
(null check plus bounds check, inlined) and each push checks capacity. C
indexes a `malloc`'d `bool *` directly. `unchecked` blocks in manual mode
(Part B, item 1) exist for code that needs to opt out of those checks. No
claim is made against Blood because Blood could not be installed or measured
here.
