import { parse } from "./parser.ts";
import { analyze, Sema } from "./sema.ts";
import { generateC } from "./codegen_c.ts";
import { generateWasm } from "./codegen_wasm.ts";
import { Diagnostic } from "./types.ts";

export { parse } from "./parser.ts";
export { analyze, Sema } from "./sema.ts";
export { generateC } from "./codegen_c.ts";
export { generateWasm } from "./codegen_wasm.ts";
export { LANGUAGE, VERSION, EDITION, FILE_EXT, CLI_NAME } from "./brand.ts";
export type { Diagnostic, Program, Expr, Stmt } from "./types.ts";

export interface CompileOptions {
  target?: "c" | "wasm" | "check";
  file?: string;
  edition?: string;
  lint?: boolean;
  testMode?: boolean;
}

export interface CompileResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  c?: string;
  wasm?: Uint8Array;
  sema?: Sema;
}

function hasErrors(diags: Diagnostic[]): boolean {
  return diags.some((d) => d.severity === "error");
}

/** Compile one Noctis source string. Imports must already be merged by the caller. */
export function compile(source: string, options: CompileOptions = {}): CompileResult {
  const target = options.target ?? "check";
  const file = options.file ?? "<input>";
  const parsed = parse(source, file);
  if (hasErrors(parsed.diagnostics)) {
    return { ok: false, diagnostics: parsed.diagnostics };
  }
  const sema = analyze(parsed.program, { lint: options.lint });
  let diagnostics = [...parsed.diagnostics, ...sema.diags];
  if (hasErrors(diagnostics)) {
    return { ok: false, diagnostics, sema };
  }
  if (target === "c" || options.testMode) {
    const cgen = generateC(parsed.program, sema, { file, testMode: options.testMode });
    diagnostics = [...diagnostics, ...cgen.diagnostics];
    return { ok: !hasErrors(diagnostics), diagnostics, c: cgen.code, sema };
  }
  if (target === "wasm") {
    const wgen = generateWasm(parsed.program, sema, { file });
    diagnostics = [...diagnostics, ...wgen.diagnostics];
    return { ok: !hasErrors(diagnostics), diagnostics, wasm: wgen.wasm, sema };
  }
  return { ok: true, diagnostics, sema };
}
