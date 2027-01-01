// Quick check: compile to WebAssembly and run it in Node with the same host
// imports the website playground uses.
import { compile } from "../compiler/dist/index.mjs";

async function runWasm(source, file = "demo.noct") {
  const r = compile(source, { target: "wasm", file });
  if (!r.ok || !r.wasm) {
    return { ok: false, output: "", diagnostics: r.diagnostics.map((d) => `${d.code}: ${d.message}`), bytes: 0 };
  }
  const out = [];
  let inst;
  const imports = {
    env: {
      print_i64: (v) => out.push(String(v)),
      print_f64: (v) => out.push(String(v)),
      print_bool: (v) => out.push(v ? "true" : "false"),
      print_str: (ptr, len) => out.push(new TextDecoder().decode(new Uint8Array(inst.exports.memory.buffer, ptr, len))),
      print_nl: () => out.push("\n"),
      print_space: () => out.push(" "),
    },
  };
  const mod = await WebAssembly.compile(r.wasm);
  inst = await WebAssembly.instantiate(mod, imports);
  if (typeof inst.exports.main !== "function") throw new Error("wasm module has no main export");
  inst.exports.main();
  return { ok: true, output: out.join(""), diagnostics: [], bytes: r.wasm.length };
}

export { runWasm };

const isMain = process.argv[1] && process.argv[1].endsWith("wasm-run-smoke.mjs");
if (isMain) {
  const src = `fn fib(n: i64) -> i64 {
    if n < 2 { return n }
    return fib(n - 1) + fib(n - 2)
}

main {
    print("hello from wasm")
    for i in 0..10 { print(i, fib(i)) }
}
`;
  const r = await runWasm(src);
  if (!r.ok) {
    console.error("FAILED", r.diagnostics);
    process.exit(1);
  }
  console.log(r.output);
  console.log("wasm bytes:", r.bytes);
}
