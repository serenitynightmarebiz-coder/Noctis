# Project example

This small project shows imports, tests, and the incremental cache.

From the repository root, after `npm run build:compiler`:

    cd examples/project
    node ../../compiler/dist/noctis.mjs check
    node ../../compiler/dist/noctis.mjs test
    node ../../compiler/dist/noctis.mjs run main.noct

`check` reads `.noctis/cache.json`. A second run reports the file as up to
date. `test` stores each test result with a hash of the code it depends on,
so changing one function reruns only the tests that call it.
