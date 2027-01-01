# Benchmark results

Measured on 2027-01-01T16:20:27.412Z with Node v24.22.1, gcc (Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0, rustc not found.

| Benchmark | Noctis external (min / median ms) | C external (min / median ms) | Rust external (min / median ms) | Noctis / C | Noctis in-process (min / median ms) | C in-process (min / median ms) | Output |
|---|---|---|---|---|---|---|---|
| fib | 11.09 / 13.66 | 10.9 / 14.47 | not run | 1.02x | 2.2 / 3.07 | 2.18 / 3.37 | `832040` |
| sum | 69.74 / 82.58 | 68.85 / 76.17 | not run | 1.01x | 61.21 / 67.09 | 61.71 / 68.99 | `3749999775000003` |
| sieve | 14.14 / 16.42 | 11.05 / 12.23 | not run | 1.28x | 7.06 / 8.06 | 3.01 / 3.49 | `78498` |
| sieve_prealloc | 42.12 / 44.17 | 23.28 / 25.57 | not run | 1.81x | 30.33 / 39.17 | 15.61 / 22.21 | `78498` |

Method:

- Noctis 0.1 compiles to C, then gcc compiles that C. The Noctis row uses `noctis build` with the default `-O2`, so both rows use gcc -O2. Generated code is compiled with `-fno-strict-aliasing` for the exact root slots.
- External timing is wall-clock time for the whole process, including startup. One warm-up run is not counted. Runs per benchmark: 10.
- In-process timing is reported by the program itself (env NOCTIS_TIME_REPORT=1, inside main), 10 runs, min and median. It excludes process startup. Noctis starts its timer after runtime init. Rust in-process timing is not implemented.
- The sieve uses a growable list of bools in Noctis and a malloc'd bool array in C. That difference is part of what is measured. sieve_prealloc is a fairness note: 10 sieve rounds on storage allocated once before the rounds (Noctis fills the list once; C mallocs once).
- Rust is measured only when `rustc` exists on the machine. Missing numbers are not estimated.

- Note: rustc was not found on this machine; Rust numbers are absent, not estimated.
- Note: sieve_prealloc is a fairness note: it runs the sieve 10 times on storage allocated once before the rounds. Noctis has no reserve, so it fills the list once before the rounds and reinitialises it each round; C allocates one malloc'd array. It isolates sieve work from list growth cost.
- Note: In-process timing covers code inside main; in Noctis it starts after runtime init. It is not comparable to the external column for very short runs because timer overhead is included.

<!-- llvm-backend:start -->
## LLVM backend

Measured on 2027-01-01T19:21:08.195Z with Node v24.22.1 and Ubuntu clang version 18.1.3 (1ubuntu1).
LLVM: `noctis build --target llvm` (typed IR to LLVM IR, then clang -O2 with the runtime shim). C: `noctis build --target c` (generated C, gcc -O2).
Wall clock around the whole process, including startup: one warm-up run, then 10 timed runs. Min and median in ms. The ratio is LLVM median divided by C median; values above 1.00x mean LLVM is slower.

| Benchmark | LLVM external (min / median ms) | C external (min / median ms) | LLVM / C | Output |
|---|---|---|---|---|
| fib | 13.42 / 15.26 | 11.29 / 13.56 | 1.13x | `832040` |
| sum | 72.91 / 76.81 | 69.51 / 74.36 | 1.03x | `3749999775000003` |
| sieve | 22.51 / 29.5 | 15.84 / 16.79 | 1.76x | `78498` |
| sieve_prealloc | 110.21 / 119.34 | 42.33 / 45.9 | 2.60x | `78498` |
<!-- llvm-backend:end -->
