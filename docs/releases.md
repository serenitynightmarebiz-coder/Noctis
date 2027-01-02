# Noctis releases

Download the latest release from the [GitHub Releases page](https://github.com/serenitynightmarebiz-coder/Noctis/releases).
Each release has a `.tar.gz` and a `.zip`, and the workflow runs the test suite before it publishes.

## 0.2.0 (in progress)

Not released yet. Planned for this release:

- Faster standard library, measured against Blood 0.0.30: the exact decimal `float()` parser, a one-pass JSON index cache, and cached regex patterns. On 2027-01-02 the C backend was faster than Blood on all three ported tasks.
- New standard library calls: `std.date`, `std.path`, `std.str`, `std.map` (hash map) and `std.log`.
- New README, crescent moon logo and the ["How to code in Noctis"](learn.md) course.
- Still to come before the tag: interfaces with default methods, generics and recoverable error values.

## 0.1.0

First working release. Compiler, CLI, C and WebAssembly backends, experimental LLVM path, editions and `migrate`, benchmarks and website.

- [Download 0.1.0](https://github.com/serenitynightmarebiz-coder/Noctis/releases/tag/v0.1.0)
- Highlights: plain and typed styles in one file, classes with single inheritance, structs, operator overloading, properties, effects and failure sets, C interop, incremental `check` and `test` caches, `noctis run` binary cache, stability tests, ported Blood benchmark tasks.
