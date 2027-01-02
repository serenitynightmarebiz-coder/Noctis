# Noctis releases

Download the latest release from the [GitHub Releases page](https://github.com/serenitynightmarebiz-coder/Noctis/releases).
Each release has a `.tar.gz` and a `.zip`, and the workflow runs the test suite before it publishes.

## 0.2.0

Second release. Memory now comes in three modes, and the standard library grew.

- [Download 0.2.0](https://github.com/serenitynightmarebiz-coder/Noctis/releases/tag/v0.2.0) (`noctis-0.2.0.tar.gz` or `.zip`)
- **Manual memory:** `alloc` and `raw_alloc` give a `raw` buffer, `buf[i]` works inside `unchecked { ... }`, `defer free(buf)` frees on block exit, and `free`/`raw_free` free now.
- **Custom memory:** `settings gc { allocator: default | frame | pool | custom | c, frame_limit: N, alloc: fn, free: fn }`, plus `arena name { ... }` blocks. Manual and custom memory work on the C backend; LLVM reports E160.
- **New standard library calls:** `std.date`, `std.path`, `std.str`, `std.map` (hash map with text keys and text or `i64` values) and `std.log`.
- **Faster standard library**, measured against Blood 0.0.30: the exact decimal `float()` parser, a one-pass JSON index cache and cached regex patterns. On 2027-01-02 the C backend was faster than Blood on all three ported tasks (JSON 2.38 vs 3.27 ms, regex 2.04 vs 3.77 ms, float 13 vs 22.22 ms).
- **Docs:** new README, crescent moon logo, the ["How to code in Noctis"](learn.md) course with chapters on maps, manual memory and custom memory, and updated tour, spec and limits pages.
- **Not built yet:** interfaces with default methods, generics, recoverable error values, and a desktop, mobile or web UI toolkit. These are the start of 0.3.

## 0.1.0

First working release. Compiler, CLI, C and WebAssembly backends, experimental LLVM path, editions and `migrate`, benchmarks and website.

- [Download 0.1.0](https://github.com/serenitynightmarebiz-coder/Noctis/releases/tag/v0.1.0)
- Highlights: plain and typed styles in one file, classes with single inheritance, structs, operator overloading, properties, effects and failure sets, C interop, incremental `check` and `test` caches, `noctis run` binary cache, stability tests, ported Blood benchmark tasks.
