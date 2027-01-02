import { VStack } from "@astryxdesign/core/VStack";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { Button } from "@astryxdesign/core/Button";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { Badge } from "@astryxdesign/core/Badge";

const PLAIN = `main {
    greet("Night")
}

greet(name) {
    print("hi", name)
}
`;

const TYPED = `needs Console

fn greet(name: str) -> void needs Console {
    let msg: str = "hi " + name
    std.io.print(mut msg)
}

main {
    greet("Night")
}
`;

const MIXED = `// Typed helpers and plain helpers in one file.
fn total(items: [i64]) -> i64 {
    let sum = 0
    for x in items {
        sum += x
    }
    return sum
}

show(label, n) {
    print(label, n)
}

main {
    let nums: [i64] = [4, 8, 15, 16, 23, 42]
    show("total:", total(nums))
}
`;

const QUICKSTART = `npm install
npm run build:compiler
npm link

noctis run examples/hello.noct
noctis new myapp
cd myapp
noctis run main.noct
noctis test
`;

const INCLUDES = [
  "Native builds through C and gcc. Call C with `extern \"C\"` and export functions to C through the C ABI.",
  "A browser playground that compiles a core subset to WebAssembly and runs it in your browser. No server is involved.",
  "Classes with single inheritance, virtual methods, and constructors. Value structs, lists, text, and simple enums.",
  "Custom binary operators on structs and classes with one operand, and properties with get and set blocks.",
  "Effects with `needs`, failure sets with `fails`, `move` checks, `const` checks, and type inference for plain functions.",
  "A conservative mark-sweep collector for managed values. `NOCTIS_GC_STRESS=1` collects on every allocation and `NOCTIS_GC_STATS=1` reports counts at exit.",
  "Manual memory with `alloc`, `free`, `defer free`, `raw_alloc` and `unchecked` blocks. Custom memory with `settings gc` allocators (`frame`, `pool`, `custom`, `c`), `frame_limit` and `arena` blocks.",
  "Standard library calls: `std.map` (hash map), `std.str`, `std.date`, `std.path`, `std.log`, indexed JSON lookup and cached regex patterns.",
  "One command set: `new`, `check`, `test`, `build`, `run`, `fmt`, `lint`, `fix`, `doc`, `explain`, `guide`, and a line REPL.",
  "Incremental `check` and selective `test` caches in `.noctis/cache.json`. Unchanged files and tests are skipped.",
  "Measured benchmarks against C on the Benchmarks page. Rust is measured only on machines with `rustc`.",
];

const MISSING = [
  "Interfaces with default methods, generics, and recoverable error values",
  "A JSON tree parser, SQLite, audio, window, and desktop, mobile or web UI helpers",
  "Raw pointers (`&` and `*` types) and per-frame limit checks in tests",
  "Contracts (`requires`, `ensures`) and opt-in proofs, property tests with shrinking, model checking, refinement types",
  "Debugger with breakpoints, profiler, SIMD types, safe auto-parallel loops, hot reload, Android and iOS targets",
  "Binding generator, Blood compatibility demo, packages from git, generated package sites, VS Code and Zed extensions",
];

export function Home() {
  return (
    <VStack gap={8}>
      <VStack gap={4}>
        <HStack gap={3} vAlign="center" wrap="wrap">
          <Badge label="0.2.0" variant="warning" />
          <Text type="supporting">MIT license, native C backend, WebAssembly playground</Text>
        </HStack>
        <Heading level={1}>Plain code first. Types and memory control when you need them.</Heading>
        <Text type="large">
          Noctis is a small systems language with two styles in one file. Beginners write{" "}
          <Text type="code" display="inline">main {"{"} greet("Night") {"}"}</Text>. Experts add
          types, effects, and memory rules to the same program.
        </Text>
        <HStack gap={3} wrap="wrap">
          <Button label="Open the playground" variant="primary" size="lg" href="/playground" />
          <Button label="Read the guide" size="lg" href="/docs" />
        </HStack>
      </VStack>

      <VStack gap={3}>
        <Heading level={2}>The same program, two ways</Heading>
        <Text>
          Plain functions skip type names and effect lists. Typed functions with{" "}
          <Text type="code" display="inline">fn</Text> are strict: every effect they use is written
          in the header. Both forms compile to the same kind of C code.
        </Text>
        <CodeBlock code={PLAIN} language="c" title="hello.noct (plain)" hasLineNumbers />
        <CodeBlock code={TYPED} language="c" title="hello.noct (typed)" hasLineNumbers />
      </VStack>

      <VStack gap={3}>
        <Heading level={2}>Mix both styles</Heading>
        <Text>
          A beginner can call a typed helper, and a typed function can call a plain one. The
          compiler checks the strict side and infers the plain side from its call sites.
        </Text>
        <CodeBlock code={MIXED} language="c" title="mixed.noct" hasLineNumbers />
      </VStack>

      <VStack gap={3}>
        <Heading level={2}>What 0.2 includes</Heading>
        {INCLUDES.map((line) => (
          <Text key={line}>- {line}</Text>
        ))}
        <HStack gap={3} wrap="wrap">
          <Button label="Benchmarks and method" href="/benchmarks" />
          <Button label="See it in the browser" href="/playground" />
        </HStack>
      </VStack>

      <VStack gap={3}>
        <Heading level={2}>Not in 0.2 yet</Heading>
        <Text>
          These items are on the roadmap. The Roadmap page marks each one as partial or not
          started.
        </Text>
        {MISSING.map((line) => (
          <Text key={line}>- {line}</Text>
        ))}
        <HStack gap={3} wrap="wrap">
          <Button label="Open the roadmap" href="/roadmap" />
        </HStack>
      </VStack>

      <VStack gap={3}>
        <Heading level={2}>Try it locally</Heading>
        <Text>
          You need Node 20 or newer and gcc for native builds. The playground needs neither. The
          npm package is not published yet, so the commands use this source tree.
        </Text>
        <CodeBlock code={QUICKSTART} language="plaintext" title="terminal" />
        <HStack gap={3} wrap="wrap">
          <Button label="Install steps" href="/install" />
        </HStack>
      </VStack>
    </VStack>
  );
}
