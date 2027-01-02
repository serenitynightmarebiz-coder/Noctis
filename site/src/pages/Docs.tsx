import type { ReactNode } from "react";
import { useParams } from "react-router-dom";
import { VStack } from "@astryxdesign/core/VStack";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { Button } from "@astryxdesign/core/Button";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";

interface DocPage {
  slug: string;
  title: string;
  summary: string;
  body: ReactNode;
}

const HELLO = `main {
    greet("Night")
}

greet(name) {
    print("hi", name)
}
`;

const MIXED = `needs Console

// Strict: every effect is listed.
fn add(a: i64, b: i64) -> i64 {
    return a + b
}

// Plain: types come from call sites.
show(label, value) {
    print(label, value)
}

main {
    show("sum =", add(20, 22))
}
`;

const STRUCTS = `struct Vec2 {
    x: f64
    y: f64

    fn length(self) -> f64 {
        return std.math.sqrt(self.x * self.x + self.y * self.y)
    }
}

class Animal {
    name: str

    fn new(name: str) {
        self.name = name
    }

    fn speak(self) -> str {
        return "..."
    }
}

class Dog extends Animal {
    fn new(name: str) {
        self.name = name
    }

    fn speak(self) -> str {
        return self.name + " says woof"
    }
}

main {
    let p = Vec2 { x: 3.0, y: 4.0 }
    let a: Animal = Dog("Rex")
    print(p.length(), a.speak())
}
`;

const OPERATORS_PROPERTIES = `struct Vec2 {
    x: f64
    y: f64

    operator + (other: Vec2) -> Vec2 {
        return Vec2 { x: self.x + other.x, y: self.y + other.y }
    }
}

struct Counter {
    n: i64

    property value: i64 { get { return self.n } set(v) { self.n = v } }
}

main {
    let a = Vec2 { x: 1.0, y: 2.0 }
    let b = a + a
    print(b.x, b.y)
    let c = Counter { n: 0 }
    c.value = 5
    print(c.value, c.n)
}
`;

const ERRORS = `fn loud(name: str) -> void {
    print("HEY", name)
}

main {
    loud("Night")
}
`;

const FIXED = `fn loud(name: str) -> void needs Console {
    print("HEY", name)
}

main {
    loud("Night")
}
`;

const C_CALL = `extern "C" fn c_add(a: i64, b: i64) -> i64

main {
    print("from C:", c_add(40, 2))
}
`;

const C_EXPORT = `export fn triple(x: i64) -> i64 {
    return x * 3
}
`;

const C_MAIN = `#include <stdint.h>
#include <stdio.h>

extern int64_t triple(int64_t x);

int main(void) {
    printf("%lld\\n", (long long)triple(14));
    return 0;
}
`;

const LISTS = `main {
    let xs: [i64] = [1, 2, 3]
    xs.push(4)
    print(xs, xs.len(), xs[0], xs.pop())

    let names = ["a", "b"]
    let text = "Night"
    print(names[1], text.len(), text[0], "n=" + 7)
}
`;

function Table({ rows }: { rows: [string, string][] }) {
  return (
    <VStack gap={1}>
      {rows.map(([a, b]) => (
        <HStack key={a} gap={2} wrap="wrap">
          <Text type="code">{a}</Text>
          <Text type="supporting">{b}</Text>
        </HStack>
      ))}
    </VStack>
  );
}

export const DOC_PAGES: DocPage[] = [
  {
    slug: "start",
    title: "Start",
    summary: "Write, run, and test your first program.",
    body: (
      <VStack gap={4}>
        <Text>
          A Noctis program has a <Text type="code" display="inline">main</Text> block. Functions
          do not need the <Text type="code" display="inline">fn</Text> keyword or type names in
          plain style.
        </Text>
        <CodeBlock code={HELLO} language="c" title="hello.noct" hasLineNumbers />
        <Text>Build and run it with the command line tool:</Text>
        <CodeBlock code={`noctis run hello.noct\nnoctis check hello.noct\nnoctis build hello.noct -o hello\n./hello`} language="plaintext" title="terminal" />
        <Text>
          <Text type="code" display="inline">noctis check</Text> stores its result in{" "}
          <Text type="code" display="inline">.noctis/cache.json</Text>. A second run reports the
          file as up to date without type checking it again.
        </Text>
        <Text>Add a test block to the same file, then run it:</Text>
        <CodeBlock
          code={`test "greeting works" {\n    assert(1 + 1 == 2)\n}\n\n// noctis test\n// pass - greeting works`}
          language="c"
          title="add a test"
        />
        <Text>
          The playground runs a WebAssembly subset in your browser. Install steps are on the{" "}
          <Text type="code" display="inline">Install</Text> page.
        </Text>
      </VStack>
    ),
  },
  {
    slug: "language",
    title: "Language",
    summary: "Types, control flow, functions, structs, classes, lists, and text.",
    body: (
      <VStack gap={4}>
        <Heading level={2}>Values and names</Heading>
        <Text>
          Whole numbers are <Text type="code" display="inline">i64</Text>, decimal numbers are{" "}
          <Text type="code" display="inline">f64</Text>, true and false are{" "}
          <Text type="code" display="inline">bool</Text>, and text is{" "}
          <Text type="code" display="inline">str</Text>. Lists are written{" "}
          <Text type="code" display="inline">[T]</Text>. Declare values with{" "}
          <Text type="code" display="inline">let</Text> or{" "}
          <Text type="code" display="inline">const</Text>. An untyped function parameter takes its
          type from the call sites.
        </Text>
        <CodeBlock
          code={`let n = 42                 // i64\nlet x: f64 = 1.5           // f64\nlet ok = true              // bool\nlet name = "Night"         // str\nconst limit = 10           // assignment is an error\n\nfor i in 0..5 { print(i) } // 0, 1, 2, 3, 4\nwhile n > 40 { n -= 1 }\n\nif n == 40 {\n    print("done")\n} else {\n    print("not yet")\n}`}
          language="c"
          title="basics.noct"
        />
        <Heading level={2}>Plain and typed functions</Heading>
        <Text>
          A function with <Text type="code" display="inline">fn</Text> is strict. It must list
          every effect it uses. Plain functions are lenient, so beginners do not write effect
          lists. Both forms can live in one file and call each other.
        </Text>
        <CodeBlock code={MIXED} language="c" title="mixed.noct" hasLineNumbers />
        <Heading level={2}>Structs and classes</Heading>
        <Text>
          Structs are value types: assignment copies them. Classes are reference types with single
          inheritance, virtual methods, and a <Text type="code" display="inline">new</Text>{" "}
          constructor. A base constructor with no parameters runs automatically.
        </Text>
        <CodeBlock code={STRUCTS} language="c" title="shapes.noct" hasLineNumbers />
        <Heading level={2}>Operators and properties</Heading>
        <Text>
          Structs and classes support binary operators with one operand:
          <Text type="code" display="inline">operator + (other: T)</Text>. Properties declare
          a name, a type, and get and/or set blocks. Reading a property calls the get accessor;
          assigning to it calls the set accessor.
        </Text>
        <CodeBlock code={OPERATORS_PROPERTIES} language="c" title="operators_properties.noct" hasLineNumbers />
        <Heading level={2}>Lists and text</Heading>
        <Text>
          Lists hold i64, f64, bool, str, or class values. Lists of struct values are not supported
          in 0.1. Text joins with <Text type="code" display="inline">+</Text> and converts numbers
          and bools on the right side.
        </Text>
        <CodeBlock code={LISTS} language="c" title="lists.noct" hasLineNumbers />
        <Text type="supporting">
          Not in 0.2: interfaces with default methods, generics, and recoverable error values. The
          parser reports a clear error for these. Maps are in: use `std.map.new()` and the other
          `std.map` calls.
        </Text>
      </VStack>
    ),
  },
  {
    slug: "effects-memory",
    title: "Effects and memory",
    summary: "needs, fails, move, and the managed heap.",
    body: (
      <VStack gap={4}>
        <Heading level={2}>Effects and failures</Heading>
        <Text>
          A strict function declares the effects it needs:{" "}
          <Text type="code" display="inline">Console</Text>,{" "}
          <Text type="code" display="inline">FileSystem</Text>,{" "}
          <Text type="code" display="inline">Env</Text>,{" "}
          <Text type="code" display="inline">Clock</Text>, or{" "}
          <Text type="code" display="inline">Random</Text>. If it calls something that needs an
          effect it did not declare, the compiler reports E040 and names the missing effect.
        </Text>
        <CodeBlock code={ERRORS} language="c" title="missing effect" hasLineNumbers />
        <Text>
          <Text type="code" display="inline">noctis fix</Text> adds the missing clause, or you can
          write it yourself:
        </Text>
        <CodeBlock code={FIXED} language="c" title="after the fix" hasLineNumbers />
        <Text>
          <Text type="code" display="inline">fails Name</Text> works the same way for failures.
          Inside a strict function, <Text type="code" display="inline">fail</Text> is allowed only
          when the header lists a failure. In 0.1 a <Text type="code" display="inline">fail</Text>{" "}
          stops the program with a message and exit code 1; error values that can be handled are on
          the roadmap.
        </Text>
        <Text>
          <Text type="code" display="inline">move x</Text> hands a value to a call. Using{" "}
          <Text type="code" display="inline">x</Text> after that is an error (E050).{" "}
          <Text type="code" display="inline">const</Text> values cannot be assigned again (E051).
        </Text>
        <Heading level={2}>The managed heap</Heading>
        <Text>
          Plain code never frees memory by hand. Every string, list, and class object is allocated
          on a managed heap. The runtime uses a conservative mark-sweep collector: it scans the C
          stack and live object payloads for pointers into the allocation table, marks what it
          finds, and frees the rest. There is no type metadata and no reference counting.
        </Text>
        <CodeBlock
          code={`NOCTIS_GC_STRESS=1 noctis run gc.noct   # collect on every allocation\nNOCTIS_GC_STATS=1 noctis run gc.noct    # print allocations, collections, live objects`}
          language="plaintext"
          title="collector switches"
        />
        <Text>
          Experts can also take control. Manual memory uses <Text type="code" display="inline">alloc</Text>,{" "}
          <Text type="code" display="inline">free</Text>,{" "}
          <Text type="code" display="inline">defer free(b)</Text> and{" "}
          <Text type="code" display="inline">unchecked</Text> blocks. Custom memory uses{" "}
          <Text type="code" display="inline">settings gc</Text> allocators (`default`, `frame`, `pool`,
          `custom`, `c`), `frame_limit`, and `arena` blocks. There are no raw pointer types. The collector runs with gcc <Text type="code" display="inline">-O0</Text> by
          default for this reason. <Text type="code" display="inline">--opt 2</Text> is available
          for benchmarks and for code that allocates little.
        </Text>
      </VStack>
    ),
  },
  {
    slug: "stdlib",
    title: "Standard functions",
    summary: "What ships in 0.1 and which effect each call needs.",
    body: (
      <VStack gap={4}>
        <Heading level={2}>Built in</Heading>
        <Table
          rows={[
            ["print(...), println(...)", "Print values on one line. Needs Console."],
            ["len(x)", "Length of text or a list."],
            ["str(x), int(x), float(x)", "Convert between text, whole numbers, and decimals."],
            ["assert(cond), assert(cond, msg)", "Stop the program when cond is false."],
            ["input()", "Read one line from the keyboard. Needs Console."],
          ]}
        />
        <Heading level={2}>std namespaces</Heading>
        <Table
          rows={[
            ["std.io.print, std.io.println, std.io.input", "Same as the built-ins. Needs Console."],
            ["std.fs.read(path) -> str", "Read a whole file. Needs FileSystem. Stops on error."],
            ["std.fs.write(path, text) -> bool", "Write a file. Needs FileSystem."],
            ["std.fs.exists(path) -> bool", "Check a path. Needs FileSystem."],
            ["std.cli.args() -> [str]", "Program arguments as text. Needs Env."],
            ["std.env.get(name) -> str", "Environment value, or empty text. Needs Env."],
            ["std.time.now_ms() -> i64", "Monotonic milliseconds. Needs Clock."],
            ["std.time.sleep(ms)", "Sleep. Needs Clock."],
            ["std.random.next() -> i64", "Next pseudo random whole number. Needs Random."],
            ["std.math.sqrt, floor, ceil, sin, cos, pow", "Decimal math. Returns f64."],
            ["std.math.abs, min, max", "Whole or decimal values of the same type."],
          ]}
        />
        <Text>
          Lists have <Text type="code" display="inline">len()</Text>,{" "}
          <Text type="code" display="inline">push(x)</Text>, and{" "}
          <Text type="code" display="inline">pop()</Text>. Text has{" "}
          <Text type="code" display="inline">len()</Text>. Index out of range stops the program
          with a message.
        </Text>
        <Text type="supporting">
          Includes `std.map`, `std.str`, `std.date`, `std.path`, `std.log`, indexed JSON lookup and
          cached regex patterns. Not in 0.2: a JSON tree parser, SQLite, and game helpers beyond
          what you write yourself. See the Roadmap page.
        </Text>
      </VStack>
    ),
  },
  {
    slug: "cli",
    title: "Command line",
    summary: "new, check, test, build, run, fmt, lint, fix, doc, explain, guide, REPL.",
    body: (
      <VStack gap={4}>
        <Table
          rows={[
            ["noctis new <name> [--template cli|game|web]", "Create a project from a template."],
            ["noctis check [files] [--json] [--lint]", "Type check. Reuses .noctis/cache.json."],
            ["noctis test [files] [--json] [--force]", "Run tests. Skips tests whose code and dependencies did not change."],
            ["noctis build <file> [-o out] [--emit c] [--target c|wasm] [--opt 0-3] [--lib] [--link file.c]", "Build a native binary, C source, or a WebAssembly module."],
            ["noctis run <file> [-- args...]", "Build and run. Arguments after -- go to the program."],
            ["noctis fmt [files] [--check]", "Trim trailing spaces and extra blank lines. It does not re-indent."],
            ["noctis lint [files]", "Check plus unused variable warnings (W001)."],
            ["noctis fix [files]", "Add missing needs/fails clauses found by the checker."],
            ["noctis doc [files]", "Write .noctis/codebase.md, a plain map of files, functions, types, and tests."],
            ["noctis explain <code>", "Explain a diagnostic code with an example and a fix."],
            ["noctis guide", "Print the offline user guide."],
            ["noctis", "Start the line REPL. Each line runs on its own."],
          ]}
        />
        <Heading level={2}>Diagnostics</Heading>
        <Text>
          Errors print as <Text type="code" display="inline">file:line:col: error CODE: message</Text>{" "}
          with a <Text type="code" display="inline">help:</Text> line when the compiler knows a
          fix. Add <Text type="code" display="inline">--json</Text> to check, lint, test, or build
          to get a JSON object with the same fields.
        </Text>
        <CodeBlock
          code={`fn loud(name: str) -> void {\n    print("HEY", name)\n}\n\n// $ noctis check\n// file.noct:2:5: error E040: \\\`loud\\\` calls \\\`print\\\`, which needs \\\`Console\\\`, ...\n//   help: Add \\\`needs Console\\\` to the header of \\\`loud\\\`.`}
          language="plaintext"
          title="error example"
        />
        <Heading level={2}>Caches</Heading>
        <Text>
          <Text type="code" display="inline">check</Text> stores a hash and the file list for each
          entry. When the files did not change, it reports the file as up to date without parsing
          it. <Text type="code" display="inline">test</Text> stores a hash of each test and every
          declaration it calls. Changing one function reruns only the tests that depend on it. Use{" "}
          <Text type="code" display="inline">--no-cache</Text> or{" "}
          <Text type="code" display="inline">--force</Text> to ignore the cache.
        </Text>
        <Heading level={2}>Imports</Heading>
        <Text>
          <Text type="code" display="inline">import "math.noct"</Text> loads a file relative to the
          importing file. Imported functions, structs, and classes are available by name. Missing
          files (E060), cycles (E061), and duplicate names (E020) are errors.
        </Text>
        <Text type="supporting">
          Not in 0.1: debug, profile, tune, bind, lsp, and packages from git. Those commands print
          that they are not implemented.
        </Text>
      </VStack>
    ),
  },
  {
    slug: "c-interop",
    title: "C interop",
    summary: "Call C functions and export Noctis functions through the C ABI.",
    body: (
      <VStack gap={4}>
        <Heading level={2}>Call C</Heading>
        <Text>
          Declare an <Text type="code" display="inline">extern "C"</Text> function with no body.
          Link the C file at build time with <Text type="code" display="inline">--link</Text>.
        </Text>
        <CodeBlock code={C_CALL} language="c" title="call_c.noct" hasLineNumbers />
        <CodeBlock
          code={`#include <stdint.h>\nint64_t c_add(int64_t a, int64_t b) { return a + b; }\n\nnoctis run call_c.noct --link helper.c`}
          language="c"
          title="helper.c and command"
        />
        <Heading level={2}>Export to C</Heading>
        <Text>
          An <Text type="code" display="inline">export</Text> function gets its plain C name. Build
          with <Text type="code" display="inline">--lib</Text> so a missing{" "}
          <Text type="code" display="inline">main</Text> is allowed, and link a C file that has{" "}
          <Text type="code" display="inline">main</Text>.
        </Text>
        <CodeBlock code={C_EXPORT} language="c" title="lib.noct" hasLineNumbers />
        <CodeBlock code={C_MAIN} language="c" title="cmain.c" hasLineNumbers />
        <CodeBlock code={`noctis build lib.noct --lib --link cmain.c -o app\n./app`} language="plaintext" title="terminal" />
        <Heading level={2}>Boundary rules</Heading>
        <Text>
          Only <Text type="code" display="inline">i64</Text>,{" "}
          <Text type="code" display="inline">f64</Text>,{" "}
          <Text type="code" display="inline">bool</Text>,{" "}
          <Text type="code" display="inline">cstr</Text>, and{" "}
          <Text type="code" display="inline">void</Text> cross the C boundary. A{" "}
          <Text type="code" display="inline">str</Text> argument converts to{" "}
          <Text type="code" display="inline">cstr</Text> automatically at the call. Other types
          are rejected with E095, and <Text type="code" display="inline">noctis check</Text>{" "}
          reports it.
        </Text>
        <Text type="supporting">
          C++ files linked with <Text type="code" display="inline">--link</Text> compile with g++
          when they use a C++ extension, but only C interop is tested in this tree. A C++ and
          Blood interop test is on the roadmap.
        </Text>
      </VStack>
    ),
  },
  {
    slug: "playground",
    title: "Playground",
    summary: "What the browser compiler supports.",
    body: (
      <VStack gap={4}>
        <Text>
          The playground compiles your source with the same parser and type checker as the native
          compiler, then uses a separate backend that writes a WebAssembly module by hand. That
          module runs in a Web Worker so a long loop can be stopped after 3 seconds.
        </Text>
        <Table
          rows={[
            ["Supported", "Functions and calls, i64, f64, bool, str values, print, arithmetic, comparisons, && and ||, !, if/else, while, for ranges, break, continue, let, assignment, return."],
            ["Not supported", "Structs, classes, lists, text joins with +, text indexing, standard library calls other than print, and enums as values."],
          ]}
        />
        <Text>
          When a program uses something outside the subset, the playground shows E090 with the line
          to change. The native compiler runs the full language:
        </Text>
        <CodeBlock code={`noctis run my_program.noct`} language="plaintext" title="terminal" />
        <Text>
          The native compiler writes C and calls gcc; the WebAssembly backend is separate code. A
          bug can exist in one and not the other, so the compiler test suite covers both.
        </Text>
      </VStack>
    ),
  },
];

function DocsNav({ current }: { current?: string }) {
  return (
    <HStack gap={2} wrap="wrap">
      {DOC_PAGES.map((p) => (
        <Button
          key={p.slug}
          label={p.title}
          size="sm"
          href={`/docs/${p.slug}`}
          variant={p.slug === current ? "primary" : "secondary"}
        />
      ))}
    </HStack>
  );
}

export function Docs() {
  const { slug } = useParams();
  if (!slug) {
    return (
      <VStack gap={4}>
        <Heading level={1}>Docs</Heading>
        <Text>
          Seven short pages cover the language, the command line tool, C interop, and the
          playground subset. Each page has its own address.
        </Text>
        <VStack gap={3}>
          {DOC_PAGES.map((p) => (
            <HStack key={p.slug} gap={2} vAlign="center" wrap="wrap">
              <Button label={p.title} href={`/docs/${p.slug}`} size="sm" />
              <Text type="supporting">{p.summary}</Text>
            </HStack>
          ))}
        </VStack>
      </VStack>
    );
  }
  const index = DOC_PAGES.findIndex((p) => p.slug === slug);
  const page = index >= 0 ? DOC_PAGES[index] : undefined;
  if (!page) {
    return (
      <VStack gap={4}>
        <Heading level={1}>Docs page not found</Heading>
        <Text>There is no page at that address. Pick a page below.</Text>
        <DocsNav />
      </VStack>
    );
  }
  const prev = index > 0 ? DOC_PAGES[index - 1] : undefined;
  const next = index < DOC_PAGES.length - 1 ? DOC_PAGES[index + 1] : undefined;
  return (
    <VStack gap={4}>
      <DocsNav current={page.slug} />
      <VStack gap={1}>
        <Heading level={1}>{page.title}</Heading>
        <Text type="supporting">{page.summary}</Text>
      </VStack>
      {page.body}
      <HStack gap={2} wrap="wrap" paddingBlock={2}>
        {prev && <Button label={`Previous: ${prev.title}`} href={`/docs/${prev.slug}`} />}
        {next && <Button label={`Next: ${next.title}`} variant="primary" href={`/docs/${next.slug}`} />}
        <Button label="Open the playground" href="/playground" />
      </HStack>
    </VStack>
  );
}
