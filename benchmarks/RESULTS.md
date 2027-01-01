# Benchmark results

Measured on 2027-01-01T11:22:35.994Z with Node v24.22.1, gcc (Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0, rustc not found.

| Benchmark | Noctis external (min / median ms) | C external (min / median ms) | Rust external (min / median ms) | Noctis / C | Noctis in-process (min / median ms) | C in-process (min / median ms) | Output |
|---|---|---|---|---|---|---|---|
| fib | 10.49 / 13.76 | 11 / 13.65 | not run | 0.95x | 2.29 / 2.97 | 2.28 / 2.83 | `832040` |
| sum | 72.89 / 84.46 | 70.37 / 76.42 | not run | 1.04x | 60.91 / 66.36 | 61.08 / 62.83 | `3749999775000003` |
| sieve | 15.41 / 17.48 | 11.65 / 12.9 | not run | 1.32x | 7.08 / 7.53 | 2.83 / 2.98 | `78498` |
| sieve_prealloc | 41.75 / 45.15 | 23.34 / 25.73 | not run | 1.79x | 32.42 / 37.09 | 15.54 / 16.64 | `78498` |

Method:

- Noctis 0.1 compiles to C, then gcc compiles that C. The Noctis row uses `noctis build` with the default `-O2`, so both rows use gcc -O2. Generated code is compiled with `-fno-strict-aliasing` for the exact root slots.
- External timing is wall-clock time for the whole process, including startup. One warm-up run is not counted. Runs per benchmark: 10.
- In-process timing is reported by the program itself (env NOCTIS_TIME_REPORT=1, inside main), 10 runs, min and median. It excludes process startup. Noctis starts its timer after runtime init. Rust in-process timing is not implemented.
- The sieve uses a growable list of bools in Noctis and a malloc'd bool array in C. That difference is part of what is measured. sieve_prealloc is a fairness note: 10 sieve rounds on storage allocated once before the rounds (Noctis fills the list once; C mallocs once).
- Rust is measured only when `rustc` exists on the machine. Missing numbers are not estimated.

- Note: rustc was not found on this machine; Rust numbers are absent, not estimated.
- Note: sieve_prealloc is a fairness note: it runs the sieve 10 times on storage allocated once before the rounds. Noctis has no reserve, so it fills the list once before the rounds and reinitialises it each round; C allocates one malloc'd array. It isolates sieve work from list growth cost.
- Note: In-process timing covers code inside main; in Noctis it starts after runtime init. It is not comparable to the external column for very short runs because timer overhead is included.
