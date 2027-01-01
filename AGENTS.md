<!-- unslopify:session-start:start -->
Load `unslopify` before the first user-visible response in every session. Keep it active for all model-authored English questions and prose.
<!-- unslopify:session-start:end -->

# Noctis repository notes

- Project name: Noctis. The workspace folder is still named `Pulse` for chat history reasons. Use "Noctis" in all project text.
- `compiler/` holds the TypeScript compiler, CLI, checks, C backend, and WebAssembly backend.
- `site/` holds the Astryx + Vite website. Its playground imports the compiler source.
- `examples/`, `benchmarks/`, `docs/` hold programs, measured benchmarks, and design notes.
- Run `npm test` at the root for compiler tests. Run `npm test` in `site/` for site checks.
- Do not claim a feature works unless a test covers it. Keep the README feature table honest.
- The language name is defined in `compiler/src/brand.ts` and `site/src/brand.ts`. Change it there first.
