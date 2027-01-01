import { VStack } from "@astryxdesign/core/VStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Table } from "@astryxdesign/core/Table";
import results from "../../../benchmarks/results.json";

interface Timing {
  min: number;
  median: number;
  times: number[];
  output: string;
  error?: string;
}

interface BenchResult {
  name: string;
  description: string;
  implementations: {
    noctis?: Timing;
    c?: Timing;
    rust?: Timing;
  };
  outputsMatch?: boolean;
  builds: Record<string, { ok: boolean; skipped?: boolean; reason?: string }>;
}

interface ResultsFile {
  date: string;
  machine: { platform: string; arch: string; node: string; gcc: string | null; rustc: string | null };
  method: { noctis: string; c: string; rust: string; timing: string };
  benchmarks: BenchResult[];
  notes: string[];
}

const data = results as unknown as ResultsFile;

function fmt(b: BenchResult, key: "noctis" | "c" | "rust"): string {
  const t = b.implementations[key];
  if (t && !t.error) return `${t.min} / ${t.median}`;
  if (t?.error) return `error: ${t.error}`;
  if (b.builds[key]?.skipped) return "not run (no rustc)";
  return "not run";
}

const rows = data.benchmarks.map((b) => ({
  name: b.name,
  noctis: fmt(b, "noctis"),
  c: fmt(b, "c"),
  rust: fmt(b, "rust"),
  ratio:
    b.implementations.noctis && b.implementations.c && !b.implementations.noctis.error && !b.implementations.c.error
      ? `${(b.implementations.noctis.min / b.implementations.c.min).toFixed(2)}x`
      : "n/a",
  output: b.implementations.noctis?.output ?? b.implementations.c?.output ?? "",
}));

const columns = [
  { key: "name", header: "Benchmark" },
  { key: "noctis", header: "Noctis ms (min / median)" },
  { key: "c", header: "C ms (min / median)" },
  { key: "rust", header: "Rust ms (min / median)" },
  { key: "ratio", header: "Noctis / C" },
  { key: "output", header: "Output" },
];

export function Benchmarks() {
  return (
    <VStack gap={6}>
      <VStack gap={2}>
        <Heading level={1}>Benchmarks</Heading>
        <Text>
          These numbers come from <Text type="code" display="inline">node benchmarks/run.mjs</Text>{" "}
          in this repository. Each timing is wall-clock time for the whole process, including
          startup. The script runs one warm-up pass, then several timed passes, and records the
          minimum and median in milliseconds.
        </Text>
        <Text type="supporting">
          Run on {data.date}. Node {data.machine.node}, gcc {data.machine.gcc ?? "not found"} (x86
          Linux, no rustc installed).
        </Text>
      </VStack>

      <VStack gap={2}>
        <Heading level={2}>Results</Heading>
        <Table data={rows} columns={columns} idKey="name" density="compact" />
        <Text type="supporting">
          All three programs print the same output in every implementation that ran.
        </Text>
      </VStack>

      <VStack gap={2}>
        <Heading level={2}>Method</Heading>
        <Text>- Noctis: {data.method.noctis}.</Text>
        <Text>- C: {data.method.c}.</Text>
        <Text>- Rust: {data.method.rust}.</Text>
        <Text type="supporting">{data.method.timing}</Text>
        <Text>
          Noctis 0.1 does not write machine code directly. It writes C, and gcc compiles that C.
          Both the Noctis row and the C row use gcc -O2, so the comparison measures the generated
          C plus the small runtime, not a separate code generator.
        </Text>
        {data.notes.map((n) => (
          <Text key={n} type="supporting">
            Note: {n}
          </Text>
        ))}
      </VStack>

      <VStack gap={2}>
        <Heading level={2}>What the numbers mean</Heading>
        <Text>
          fib and sum perform the same work as the C versions and land within run-to-run noise of
          them. The sieve is slower: Noctis stores the flags in a growable, garbage-collected list
          of bools, while the C version uses one malloc'd byte array. That gap is real and comes
          from the list representation, not from the arithmetic.
        </Text>
        <Text>
          One machine, one run is not a specification. Repeat the script on your hardware before
          you rely on these numbers. Rust is not measured here because rustc is not installed on
          this machine; the script measures it automatically wherever rustc exists.
        </Text>
      </VStack>

      <VStack gap={2}>
        <Heading level={2}>Honest limits</Heading>
        <Text>
          No benchmark measures memory use, compile time, or GC pause time. No result claims
          safety or speed for unmeasured programs. The runtime runs with gcc -O2 for these
          allocation-light kernels; the command line tool defaults to -O0 so the conservative
          collector can scan the stack reliably.
        </Text>
        <Badge label="Measured, not estimated" variant="neutral" />
      </VStack>

      <Button label="Back to the playground" href="/playground" />
    </VStack>
  );
}
