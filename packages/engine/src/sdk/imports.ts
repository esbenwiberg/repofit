import { parse } from "@babel/parser";
import { traverseFast } from "@babel/types";

/** Runtime edges only. Omit type-only imports and literal examples in source text. */
export function relativeImports(path: string, source: string): string[] | null {
  const edges: string[] = [];
  try {
    const ast = parseModule(path, source);
    traverseFast(ast, (node) => {
      let name: string | undefined;
      if (
        node.type === "ImportDeclaration" &&
        node.importKind !== "type" &&
        (!node.specifiers.length ||
          node.specifiers.some((s) => s.type !== "ImportSpecifier" || s.importKind !== "type"))
      )
        name = node.source.value;
      if (node.type === "ExportAllDeclaration" && node.exportKind !== "type")
        name = node.source.value;
      if (
        node.type === "ExportNamedDeclaration" &&
        node.exportKind !== "type" &&
        node.specifiers.some((s) => s.type !== "ExportSpecifier" || s.exportKind !== "type")
      )
        name = node.source?.value;
      if (node.type === "ImportExpression" && node.source.type === "StringLiteral")
        name = node.source.value;
      if (
        node.type === "CallExpression" &&
        node.callee.type === "Identifier" &&
        node.callee.name === "require" &&
        node.arguments[0]?.type === "StringLiteral"
      )
        name = node.arguments[0].value;
      if (name?.startsWith(".")) edges.push(name);
    });
    return edges;
  } catch {
    return null;
  }
}

function parseModule(path: string, source: string) {
  return parse(source, {
    sourceType: "unambiguous",
    createImportExpressions: true,
    plugins: [
      "decorators-legacy",
      ...(/\.[cm]?ts$/i.test(path) ? [] : ["jsx" as const]),
      "typescript",
    ],
  });
}

/** Preserve line spans, template expressions and literal HTTP arguments for network checks. */
export function testCode(path: string, source: string) {
  if (!/\.[cm]?[jt]sx?$/i.test(path)) return source;
  try {
    const ast = parseModule(path, source);
    const spans: { start: number; end: number; value: string }[] = [];
    function mask(node: { start?: number | null; end?: number | null }, literal = false) {
      if (node.start == null || node.end == null) return;
      const text = source.slice(node.start, node.end);
      if (literal && /^["'`]?https?:\/\//.test(text)) return;
      spans.push({
        start: node.start,
        end: node.end,
        value: text.replace(/[^\r\n]/g, literal ? "_" : " "),
      });
    }
    for (const comment of ast.comments ?? []) mask(comment);
    traverseFast(ast, (node) => {
      if (
        node.type === "StringLiteral" ||
        node.type === "TemplateElement" ||
        node.type === "RegExpLiteral" ||
        node.type === "DirectiveLiteral"
      )
        mask(node, true);
    });
    let offset = 0;
    const chunks: string[] = [];
    for (const span of spans.sort((a, b) => a.start - b.start)) {
      chunks.push(source.slice(offset, span.start), span.value);
      offset = span.end;
    }
    return chunks.join("") + source.slice(offset);
  } catch {
    return source;
  }
}
