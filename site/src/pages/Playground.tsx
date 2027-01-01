import { useCallback, useEffect, useRef, useState } from "react";
import { VStack } from "@astryxdesign/core/VStack";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { Button } from "@astryxdesign/core/Button";
import { Badge } from "@astryxdesign/core/Badge";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { TextArea } from "@astryxdesign/core/TextArea";
import { compile, type Diagnostic } from "../../../compiler/src/index";
import { EXAMPLES } from "../data/examples";

type Status = "idle" | "running" | "ok" | "error";

function runWasmInWorker(bytes: Uint8Array, timeoutMs = 3000): Promise<{ output: string; error?: string }> {
  return new Promise((resolve) => {
    const workerSource = `
self.onmessage = async (ev) => {
  const bytes = ev.data.bytes;
  const out = [];
  let inst;
  const imports = {
    env: {
      print_i64: (v) => out.push(String(v)),
      print_f64: (v) => out.push(String(v)),
      print_bool: (v) => out.push(v ? "true" : "false"),
      print_str: (ptr, len) => out.push(new TextDecoder().decode(new Uint8Array(inst.exports.memory.buffer, ptr, len))),
      print_nl: () => out.push("\\n"),
      print_space: () => out.push(" "),
    },
  };
  try {
    const mod = await WebAssembly.compile(bytes);
    inst = await WebAssembly.instantiate(mod, imports);
    if (typeof inst.exports.main !== "function") throw new Error("the module has no main export");
    inst.exports.main();
    self.postMessage({ ok: true, output: out.join("") });
  } catch (err) {
    self.postMessage({ ok: false, output: out.join(""), error: String((err && err.message) || err) });
  }
};
`;
    const blob = new Blob([workerSource], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    const worker = new Worker(url);
    let finished = false;
    const finish = (result: { output: string; error?: string }) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(url);
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish({ output: "", error: `Stopped after ${timeoutMs} ms. A loop may never end.` });
    }, timeoutMs);
    worker.onmessage = (ev) => {
      const d = ev.data as { ok: boolean; output: string; error?: string };
      finish(d.ok ? { output: d.output } : { output: d.output, error: d.error ?? "run failed" });
    };
    worker.onerror = (ev) => finish({ output: "", error: ev.message || "worker error" });
    const copy = bytes.slice();
    worker.postMessage({ bytes: copy }, [copy.buffer]);
  });
}

export function Playground() {
  const [exampleId, setExampleId] = useState(EXAMPLES[0]!.id);
  const [source, setSource] = useState(EXAMPLES[0]!.code);
  const [output, setOutput] = useState("");
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [status, setStatus] = useState<Status>("idle");
  const [timeMs, setTimeMs] = useState(0);
  const runId = useRef(0);

  const run = useCallback(async (code: string) => {
    const id = ++runId.current;
    setStatus("running");
    setDiagnostics([]);
    const t0 = performance.now();
    let res: ReturnType<typeof compile>;
    try {
      res = compile(code, { target: "wasm", file: "playground.noct" });
    } catch (err) {
      if (id !== runId.current) return;
      setStatus("error");
      setOutput("");
      setTimeMs(performance.now() - t0);
      setDiagnostics([{ code: "E090", severity: "error", message: `The compiler failed: ${String(err)}`, line: 1 }]);
      return;
    }
    if (!res.ok || !res.wasm) {
      if (id !== runId.current) return;
      setStatus("error");
      setOutput("");
      setDiagnostics(res.diagnostics);
      setTimeMs(performance.now() - t0);
      return;
    }
    const result = await runWasmInWorker(res.wasm.slice());
    if (id !== runId.current) return;
    setTimeMs(performance.now() - t0);
    if (result.error) {
      setStatus("error");
      setOutput(result.output);
      setDiagnostics([{ code: "E090", severity: "error", message: result.error, fix: "Check for a loop that never ends, or a construct outside the playground subset.", line: 1 }]);
    } else {
      setStatus("ok");
      setOutput(result.output);
    }
  }, []);

  useEffect(() => {
    void run(EXAMPLES[0]!.code);
  }, [run]);

  const pick = (id: string) => {
    const ex = EXAMPLES.find((e) => e.id === id);
    if (!ex) return;
    setExampleId(id);
    setSource(ex.code);
    void run(ex.code);
  };

  const statusBadge =
    status === "running" ? (
      <Badge label="Running" variant="info" />
    ) : status === "ok" ? (
      <Badge label={`Done in ${Math.max(1, Math.round(timeMs))} ms`} variant="success" />
    ) : status === "error" ? (
      <Badge label="Error" variant="error" />
    ) : (
      <Badge label="Ready" variant="neutral" />
    );

  return (
    <VStack gap={5}>
      <VStack gap={2}>
        <Heading level={1}>Playground</Heading>
        <Text>
          This page compiles Noctis in your browser and runs it as WebAssembly. No server is
          involved. It runs a subset of the language; the native build has the full feature set.
        </Text>
        <Text type="supporting">
          Subset: functions, i64, f64, bool, str values, print, arithmetic, comparisons, if, while,
          for ranges, and calls. Classes, structs, lists, text joins, and other standard library
          calls are not in the subset. A loop that runs past 3 seconds is stopped.
        </Text>
      </VStack>

      <VStack gap={2}>
        <Text type="label">Examples</Text>
        <HStack gap={2} wrap="wrap">
          {EXAMPLES.map((ex) => (
            <Button
              key={ex.id}
              label={ex.label}
              size="sm"
              variant={ex.id === exampleId ? "primary" : "secondary"}
              onClick={() => pick(ex.id)}
            />
          ))}
        </HStack>
      </VStack>

      <VStack gap={2}>
        <TextArea label="Program" value={source} onChange={(v) => setSource(v)} rows={18} />
        <HStack gap={3} vAlign="center" wrap="wrap">
          <Button label="Run" variant="primary" onClick={() => void run(source)} isLoading={status === "running"} />
          {statusBadge}
        </HStack>
      </VStack>

      {diagnostics.length > 0 && (
        <VStack gap={2}>
          <Heading level={2}>Messages</Heading>
          {diagnostics.map((d, i) => (
            <VStack key={i} gap={1}>
              <Text type="code">
                {d.code} at line {d.line}: {d.message}
              </Text>
              {d.fix && <Text type="supporting">{d.fix}</Text>}
            </VStack>
          ))}
        </VStack>
      )}

      <VStack gap={2}>
        <Heading level={2}>Output</Heading>
        <CodeBlock code={output.length > 0 ? output : "(no output)"} language="plaintext" title="output" hasCopyButton={status === "ok"} isWrapped maxHeight={360} />
      </VStack>

      <HStack gap={3} wrap="wrap">
        <Button label="Read the language guide" href="/docs/language" />
        <Button label="Phone-friendly native build steps" href="/install" />
      </HStack>
    </VStack>
  );
}
