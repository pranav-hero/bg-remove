import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const roots = ["electron", "shared", "scripts", "tests", "src"];
const extensions = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);
const ignored = new Set(["node_modules", ".next", "out", "dist-electron", "release"]);

function walk(directory, files) {
  let entries;
  try {
    entries = readdirSync(directory);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (ignored.has(entry)) continue;
    const full = join(directory, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) {
      walk(full, files);
      continue;
    }
    const dot = entry.lastIndexOf(".");
    if (dot >= 0 && extensions.has(entry.slice(dot))) files.push(full);
  }
}

function commentRanges(text) {
  const source = ts.createSourceFile("file.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = new Map();
  const add = (ranges) => {
    if (!ranges) return;
    for (const range of ranges) {
      if (range.kind === ts.SyntaxKind.SingleLineCommentTrivia || range.kind === ts.SyntaxKind.MultiLineCommentTrivia) {
        found.set(range.pos, range);
      }
    }
  };
  const visit = (node) => {
    add(ts.getLeadingCommentRanges(text, node.getFullStart()));
    add(ts.getTrailingCommentRanges(text, node.getEnd()));
    ts.forEachChild(node, visit);
  };
  visit(source);
  add(ts.getLeadingCommentRanges(text, source.endOfFileToken.getFullStart()));
  add(ts.getTrailingCommentRanges(text, text.length));
  return [...found.values()].sort((a, b) => a.pos - b.pos);
}

const files = [];
for (const root of roots) walk(root, files);

const violations = [];
for (const file of files) {
  const text = readFileSync(file, "utf8");
  for (const range of commentRanges(text)) {
    const before = text.slice(0, range.pos);
    const line = before.split("\n").length;
    violations.push(`${relative(process.cwd(), file).replaceAll("\\", "/")}:${line}`);
  }
}

if (violations.length > 0) {
  process.stderr.write(`comments are not allowed:\n${violations.join("\n")}\n`);
  process.exit(1);
}
process.stdout.write(`no comments in ${files.length} files\n`);
