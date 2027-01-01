# Benchmark results

Measured on 2027-01-01T10:19:45.166Z with Node v24.22.1, gcc (Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0, rustc not found.

| Benchmark | Noctis (min / median ms) | C (min / median ms) | Rust (min / median ms) | Noctis / C | Output |
|---|---|---|---|---|---|
| fib | 11.2 / 12.35 | 11.39 / 11.89 | not run | 0.98x | `832040` |
| sum | 73.22 / 79.22 | 79.19 / 86.84 | not run | 0.92x | `3749999775000003` |
| sieve | 38.5 / 42.91 | 15.5 / 16 | not run | 2.48x | `78498` |

Method:

- Noctis 0.1 compiles to C, then gcc compiles that C. The Noctis row uses `noctis build --opt 2`, so both rows use gcc -O2.
- Each timing is wall-clock time for the whole process, including startup. One warm-up run is not counted.
- Runs per benchmark: fib 5, sum 5, sieve 3.
- The sieve uses a growable list of bools in Noctis and a malloc'd bool array in C. That difference is part of what is measured.
- Rust is measured only when `rustc` exists on the machine. Missing numbers are not estimated.

- Note: rustc was not found on this machine; Rust numbers are absent, not estimated.
