import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, resolve, relative } from "node:path";
import { createHash } from "node:crypto";
import { parse } from "./parser.ts";
import { Diagnostic, diag, Program, TopDecl } from "./types.ts";

export interface ProjectFile {
  path: string;
  abs: string;
  source: string;
  program: Program;
  decls: TopDecl[];
}

export interface LoadedProject {
  entry: string;
  files: ProjectFile[];
  program: Program;
  diagnostics: Diagnostic[];
  sources: Record<string, string>;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function displayPath(p: string): string {
  const rel = relative(process.cwd(), p);
  return rel && !rel.startsWith("..") ? rel : p;
}

/** Load an entry file and every file it imports, relative to the importing file. */
export function loadProject(entryPath: string): LoadedProject {
  let entryAbs = resolve(entryPath);
  if (!existsSync(entryAbs) && !entryPath.endsWith(".noct")) {
    const withExt = resolve(entryPath + ".noct");
    if (existsSync(withExt)) entryAbs = withExt;
  }
  const files: ProjectFile[] = [];
  const diagnostics: Diagnostic[] = [];
  const seen = new Map<string, ProjectFile>();
  const sources: Record<string, string> = {};

  const load = (abs: string, stack: string[], from?: { loc: { line: number; col: number; endCol: number; file?: string }; imp: string }): ProjectFile | null => {
    if (stack.includes(abs)) {
      diagnostics.push(diag("E061", `Import cycle: \`${from?.imp ?? abs}\` is already being loaded.`, from?.loc ?? { line: 1, col: 1, endCol: 1, file: displayPath(abs) }, "Remove one of the imports in the cycle.", "parse"));
      return null;
    }
    const already = seen.get(abs);
    if (already) return already;
    let source: string;
    try {
      if (!existsSync(abs) || statSync(abs).isDirectory()) throw new Error("missing");
      source = readFileSync(abs, "utf8");
    } catch {
      diagnostics.push(diag("E060", `Cannot read file \`${displayPath(abs)}\`.`, from?.loc ?? { line: 1, col: 1, endCol: 1, file: displayPath(abs) }, from ? `Check the import path \`${from.imp}\` relative to this file.` : "Check the file path.", "parse"));
      return null;
    }
    const shown = displayPath(abs);
    const parsed = parse(source, shown);
    diagnostics.push(...parsed.diagnostics);
    sources[shown] = source;
    const file: ProjectFile = { path: shown, abs, source, program: parsed.program, decls: [] };
    seen.set(abs, file);
    const nextStack = [...stack, abs];
    for (const d of parsed.program.decls) {
      if (d.kind !== "import") { file.decls.push(d); continue; }
      let cand = resolve(dirname(abs), d.path);
      if (!existsSync(cand) && !cand.endsWith(".noct")) {
        const withExt = cand + ".noct";
        if (existsSync(withExt)) cand = withExt;
      }
      load(cand, nextStack, { loc: d.loc, imp: d.path });
    }
    files.push(file);
    return file;
  };

  if (!existsSync(entryAbs)) {
    diagnostics.push(diag("E060", `Cannot find the file \`${displayPath(entryAbs)}\`.`, { line: 1, col: 1, endCol: 1, file: displayPath(entryAbs) }, "Check the file name, or create it with `noctis new`.", "parse"));
    return { entry: displayPath(entryAbs), files, program: { decls: [] }, diagnostics, sources };
  }

  load(entryAbs, []);
  // Imported declarations come first so that entry points can use them.
  const decls: TopDecl[] = [];
  for (const f of files) {
    if (resolve(f.abs) !== entryAbs) decls.push(...f.decls);
  }
  const entryFile = seen.get(entryAbs);
  if (entryFile) decls.push(...entryFile.decls);

  return {
    entry: displayPath(entryAbs),
    files,
    program: { decls, file: displayPath(entryAbs) },
    diagnostics,
    sources,
  };
}

export function projectHash(project: LoadedProject): string {
  const parts = Object.keys(project.sources).sort().map((k) => k + "\0" + project.sources[k]);
  return sha256(parts.join("\0"));
}
