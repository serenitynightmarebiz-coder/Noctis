import { VStack } from "@astryxdesign/core/VStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";

const WORKING = [
  "Compiler in TypeScript: lexer, parser, type checker, C backend, WebAssembly backend.",
  "Plain style with inference and strict typed style with needs/fails, move checks, and const checks, mixed in one file.",
  "Structs (value types), classes with single inheritance, virtual methods, and constructors, enums, lists, text, for/while/if, break/continue, return, fail.",
  "Custom binary operators on structs and classes: one operand for binary ops, for example `operator + (other: T) -> R` and `Vec2 + Vec2`.",
  "Properties on structs and classes: `property name: T { get { ... } set(v) { ... } }`, read with the get accessor and assign with the set accessor.",
  "Built-ins: print, len, str, int, float, assert, input, alloc, free, raw_alloc, raw_free. std: io, fs, cli, env, time, date, path, str, map, log, random, math, json, regex, http, mem.",
  "Memory in three modes: a conservative mark-sweep collector with NOCTIS_GC_STRESS and NOCTIS_GC_STATS by default; manual alloc/free/defer free/unchecked raw buffers; and custom settings gc allocators (default, frame, pool, custom, c) with frame_limit and arena blocks.",
  "C interop: extern \"C\" calls, export functions, C ABI checks, and C linking. Tests call C and export to C.",
  "CLI: new (cli, game, web templates), check, test, build, run, fmt (minimal), lint, fix, doc, explain, guide, REPL, version, help.",
  "Incremental check cache and dependency-hashed selective test cache in .noctis/cache.json.",
  "Browser playground with real WebAssembly compilation, five examples, and a 3 second loop guard.",
  "Measured benchmarks against C with results on the Benchmarks page. Rust runs only when rustc exists.",
  "Unix, Windows, and macOS compatibility of the compiler CLI is not tested; only Linux was tested.",
];

const PARTIAL = [
  "C++ interop: C++ files can be linked when they expose C ABI symbols, but only C is tested. Blood compatibility is not demonstrated because Blood is not installed here.",
  "Standard library: core functions exist, including std.map, std.date, std.path, std.str, std.log, JSON lookup and regex. Not built: a JSON tree parser, SQLite, game helpers.",
  "Memory control: raw buffers are indexed only, with no raw pointers. Maps, manual memory, unchecked and arena blocks work on the C backend only; LLVM reports E160.",
  "Formatter: trims trailing whitespace and extra blank lines only. It does not re-indent code.",
  "REPL: each line runs alone. Variables do not carry over.",
  "Fails: failure sets are checked statically, but a fail stops the program. Recoverable error values are not built.",
  "Diagnostics: JSON output exists for check, lint, test, and build. LSP and editor diagnostics are not built.",
  "Migrate: edition 2027 is the only edition, so there is nothing to migrate yet.",
];

const PLANNED = [
  "Interfaces with default methods, generic classes and functions, and recoverable error values.",
  "A JSON tree parser, SQLite, game basics (Vec2, Vec3, input, audio, window, desktop, mobile and web UI).",
  "Optional contracts with requires and ensures, refinement types, opt-in proofs, property tests with shrinking, model checking.",
  "Effects that let tests swap the file system, clock, and network.",
  "Debugger with breakpoints, profiler and tune commands, SIMD hot-loop types, auto-parallel loops where provably safe.",
  "Game hot reload of code and assets; Android and iOS as real compile targets.",
  "noctis bind for C headers and Rust libraries; unchanged Blood compilation and Blood interop with a real Blood install.",
  "Packages from git URLs and local folders with a generated package site; no central registry.",
  "Offline agent skill file, MCP server with check and run tools, LSP, VS Code and Zed extensions.",
];

function Section({ title, items, variant }: { title: string; items: string[]; variant: "success" | "warning" | "neutral" }) {
  return (
    <VStack gap={3}>
      <Heading level={2}>{title}</Heading>
      {items.map((line) => (
        <VStack key={line} gap={1}>
          <Badge label={variant === "success" ? "works in 0.2" : variant === "warning" ? "partial" : "not started"} variant={variant} />
          <Text>{line}</Text>
        </VStack>
      ))}
    </VStack>
  );
}

export function Roadmap() {
  return (
    <VStack gap={6}>
      <VStack gap={2}>
        <Heading level={1}>Roadmap</Heading>
        <Text>
          This page lists what Noctis 0.2 does today, what is partial, and what is not started. An
          item is in the first list only when a test or a measured run covers it.
        </Text>
      </VStack>
      <Section title="Working in 0.2" items={WORKING} variant="success" />
      <Section title="Partial or untested" items={PARTIAL} variant="warning" />
      <Section title="Not started" items={PLANNED} variant="neutral" />
      <VStack gap={2}>
        <Text>
          The design rule stays the same for every item: each area gets a built-in path, a custom
          path, and a manual path. Beginners never manage memory or setup. Experts control memory,
          effects, and errors.
        </Text>
        <Button label="See the measured benchmarks" href="/benchmarks" />
      </VStack>
    </VStack>
  );
}
