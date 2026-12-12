import { type ParserPlugin, parse } from "@babel/parser";
import { diffLines } from "diff";
import { commentPolicy, indexPolicyEvidence, type PolicyFix } from "./comment-policy.js";

export const SOURCE_EXTENSION = /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/i;

type ReplacementStrategy =
  | "delete-redundant"
  | "test-invariant"
  | "remove-workaround"
  | "record-rationale"
  | "refactor"
  | "relocate-notice"
  | "preserve-api-contract"
  | "replace-directive";

export type CommentFix =
  | {
      kind: "edit";
      strategy: "delete-redundant";
      instruction: string;
      start: number;
      end: number;
      replacement: string;
    }
  | { kind: "manual"; strategy: ReplacementStrategy; instruction: string }
  | PolicyFix;

export type CommentFinding = {
  rule: "no-comments";
  path: string;
  line: number;
  column: number;
  endLine: number;
  comment: string;
  fix: CommentFix;
};

type Span = { start: number; end: number };
type CommentBlock = Span & {
  line: number;
  endLine: number;
  column: number;
  indent?: string;
  directive: boolean;
  values: string[];
};

const lineBreak = /\r\n|[\n\r\u2028\u2029]/g;

function addedSpans(before: string, after: string): Span[] {
  const changes = diffLines(before.replace(lineBreak, "\n"), after.replace(lineBreak, "\n"), {
    timeout: 1000,
  });
  if (!changes) throw new Error("Changed-line comparison timed out");
  const offsets = [0];
  for (const match of after.matchAll(lineBreak)) offsets.push(match.index + match[0].length);
  offsets.push(after.length);
  let line = 0;
  return changes.flatMap((change) => {
    if (change.removed) return [];
    const start = offsets[line] ?? after.length;
    line += change.count;
    return change.added ? [{ start, end: offsets[line] ?? after.length }] : [];
  });
}

function suggest(strategy: ReplacementStrategy, instruction: string): CommentFix {
  return { kind: "manual", strategy, instruction };
}

const ordering =
  /^(?:always\s+)?((?:flush|await|wait|persist|validate|initialize|acquire|release|register|check|run|call|send|apply|close|open|load|write|save)\b.{1,90}?)\s+before\s+(.{1,90}?)(?=[.;]|$)/i;
const comparisonOutcome =
  /^(?:use|prefer)\s+.{1,120}?\s+(?:instead of|rather than|not)\s+.{1,100}?\s+so(?: that)?\s+(.{2,140}?)(?=\.(?:\s|$)|$)/i;

function isDirective(comment: string) {
  return (
    /^\/\/\/\s*</.test(comment) ||
    /(?:^\/[/*]+|[\r\n]\s*\*?)\s*[@#][\w_]/.test(comment) ||
    /^\/[/*]+\s*(?:#?(?:end)?region\b|eslint\b|jshint\b|globals?\b|exported\b|\$FlowFixMe)/i.test(
      comment,
    ) ||
    /\b(?:biome-ignore|oxlint-disable|deno-lint-ignore|prettier-ignore|istanbul\s+ignore|c8\s+ignore|v8\s+ignore|webpack\w+|sourceMappingURL|sourceURL)\b/i.test(
      comment,
    )
  );
}

function* commentBlocks(source: string, comments: ReturnType<typeof parse>["comments"]) {
  let current: CommentBlock | undefined;
  for (const comment of comments ?? []) {
    const { start, end, loc, value } = comment;
    if (start == null || end == null || !loc) throw new Error("Parser omitted comment location");
    const { line, column } = loc.start;
    const endLine = loc.end.line;
    const directive = isDirective(source.slice(start, end));
    const prefix = source.slice(start - column, start);
    const indent =
      !directive &&
      comment.type === "CommentLine" &&
      source.startsWith("//", start) &&
      !prefix.trim()
        ? prefix
        : undefined;
    if (
      current &&
      indent !== undefined &&
      current.indent === indent &&
      current.endLine + 1 === line
    ) {
      current.end = end;
      current.endLine = endLine;
      current.values.push(value);
    } else {
      if (current) yield current;
      current = { start, end, line, endLine, column, indent, directive, values: [value] };
    }
  }
  if (current) yield current;
}

function redundantReason(
  source: string,
  { start, end, values, column }: CommentBlock,
  text: string,
) {
  if (/^[\s=*#/_-]*$/.test(text)) return "Remove this empty or decorative comment.";
  const restatement = /^(return|increment)\s+`?([$A-Z_][$\w]*)`?\.?$/i.exec(text);
  if (
    !restatement ||
    values.length !== 1 ||
    !source.startsWith("//", start) ||
    source.slice(start - column, start).trim()
  ) {
    return undefined;
  }
  const next =
    /^[\t ]*(?:\r\n|[\n\r\u2028\u2029])[\t ]*(?:return[\t ]+([^\s;]+)|([^\s;]+)\+\+);/.exec(
      source.slice(end, end + 300),
    );
  const verb = restatement[1]?.toLowerCase();
  const name = restatement[2];
  return name === (verb === "return" ? next?.[1] : next?.[2])
    ? `Remove this comment: the next statement already says to ${verb} \`${name}\`.`
    : undefined;
}

function planRemoval(
  source: string,
  block: CommentBlock,
  text: string,
  facts: ReturnType<typeof indexPolicyEvidence>,
  canEdit: boolean,
): CommentFix {
  const { start, end, column } = block;
  const comment = source.slice(start, end);
  if (/^\/\*!|@(?:license|preserve)\b|\b(?:SPDX-License-Identifier|copyright)\b/i.test(comment)) {
    return suggest(
      "relocate-notice",
      "Keep required notices in place. Check license and attribution obligations before considering any relocation.",
    );
  }
  if (/^\/\*\*/.test(comment) && comment !== "/**/") {
    if (
      !/@(?:param|return|throws|type|template|example|public|deprecated|see|typedef|callback|interface|property)\b/.test(
        comment,
      ) &&
      !/^\s*(?:export|declare|class|function|interface|type|(?:public |private |protected )?[\w$]+\s*\()/u.test(
        source.slice(end, end + 200),
      )
    )
      return suggest(
        "record-rationale",
        "Keep useful context near the code. If project policy requires moving it, link a durable design note from the relevant guide.",
      );
    return suggest(
      "preserve-api-contract",
      "Keep JSDoc that carries types, published API guarantees or tool directives. Verify generated docs and type checks before any change.",
    );
  }
  if (block.directive) {
    return suggest(
      "replace-directive",
      "Resolve what the directive suppresses or move its behavior into tool configuration, then remove it and rerun the affected checks.",
    );
  }
  const policy = commentPolicy(text, facts);
  if (policy) return policy;
  const outcome = comparisonOutcome.exec(text)?.[1];
  if (outcome) {
    return suggest(
      "test-invariant",
      `Add a regression test that asserts this outcome: “${outcome}”. Verify the test before removing the comment.`,
    );
  }
  const timer = /\b(setTimeout|requestAnimationFrame|requestIdleCallback)\b/.exec(
    `${text} ${source.slice(start - Math.min(column, 200), start)} ${source.slice(end, end + 200)}`,
  )?.[1];
  if (
    /\b(?:workaround|temporary fix|hack|until .{1,70} is fixed)\b/i.test(text) ||
    (timer && /\b(?:wait|defer|timing|next tick)\b/i.test(text))
  ) {
    return suggest(
      "remove-workaround",
      timer
        ? `Replace the \`${timer}\` workaround with an API that waits for the actual readiness or lifecycle event. Reproduce the original failure in a regression test before removing the workaround and comment.`
        : "Reproduce the failure this workaround avoids, then fix the underlying behavior or put the compatibility handling behind a named API with a regression test. Remove the comment once the replacement passes.",
    );
  }
  const order = ordering.exec(text);
  if (order) {
    return suggest(
      "test-invariant",
      `Make the owning API enforce “${order[1]}” before “${order[2]}”. Add a regression test that fails if the order is reversed, then remove the comment.`,
    );
  }
  if (
    /\b(?:must(?: not)?|only if|at most|at least)\b|^never\b/i.test(text) &&
    !/\b(?:because|due to)\b/i.test(text)
  ) {
    return suggest(
      "test-invariant",
      "Make the stated constraint a type, API guarantee, or runtime check, and add a regression test for the case the comment warns about before removing it.",
    );
  }
  if (/\b(?:because|due to|trade-?off|intentional(?:ly)?|rationale)\b/i.test(text)) {
    return suggest(
      "record-rationale",
      "Make the constraint visible in the API or in a named regression test. If the reason is not evident there, record it in the relevant design decision or enforcement diagnostic before deleting the comment.",
    );
  }
  const instruction = redundantReason(source, block, text);
  if (!instruction) {
    return suggest(
      "refactor",
      "No reliable deletion-only fix. Use the comment’s intent to name the adjacent code or extract a helper; if it states a contract, prove it with a test before deleting the comment.",
    );
  }
  if (!canEdit) {
    return suggest(
      "delete-redundant",
      "Remove this redundant block in a reviewed edit; it spans unchanged lines.",
    );
  }
  const retainedLineBreaks = (comment.match(lineBreak) ?? []).join("");
  const needsTokenSeparator =
    comment.startsWith("/*") && /\S/.test(source[start - 1] ?? "") && /\S/.test(source[end] ?? "");
  return {
    kind: "edit",
    strategy: "delete-redundant",
    instruction,
    start,
    end,
    replacement: retainedLineBreaks || (needsTokenSeparator ? " " : ""),
  };
}

export function inspectComments(path: string, source: string, base?: string): CommentFinding[] {
  if (base === source) return [];
  const changed = base === undefined ? undefined : addedSpans(base, source);
  if (changed?.length === 0) return [];
  const typescript = /\.(?:[cm]?ts|tsx)$/i.test(path);
  const plugins: ParserPlugin[] = ["decorators-legacy"];
  if (typescript) plugins.push(["typescript", { dts: /\.d\.[cm]?ts$/i.test(path) }]);
  if (!typescript || /\.tsx$/i.test(path)) plugins.push("jsx");
  const file = parse(source, {
    sourceType: /\.cjs$/i.test(path) ? "commonjs" : "unambiguous",
    sourceFilename: path,
    allowUndeclaredExports: true,
    attachComment: false,
    plugins,
  });
  const findings: CommentFinding[] = [];
  let span = 0;
  let facts: ReturnType<typeof indexPolicyEvidence> | undefined;
  for (const block of commentBlocks(source, file.comments)) {
    const { start, end, line, column, endLine } = block;
    let canEdit = true;
    if (changed) {
      while (changed[span] && (changed[span]?.end ?? 0) <= start) span++;
      const overlap = changed[span];
      if (!overlap || overlap.start >= end) continue;
      canEdit = overlap.start <= start && end <= overlap.end;
    }
    const text = block.values
      .map((value) => value.replace(/^[\t ]*\*[\t ]?/gm, ""))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    facts ??= indexPolicyEvidence(file.program);
    findings.push({
      rule: "no-comments",
      path,
      line,
      column: column + 1,
      endLine,
      comment: text.length > 240 ? `${text.slice(0, 237)}…` : text,
      fix: planRemoval(source, block, text, facts, canEdit),
    });
  }
  return findings;
}

export function applyCommentEdits(source: string, findings: readonly CommentFinding[]): string {
  let cursor = 0;
  const parts: string[] = [];
  for (const { fix } of findings) {
    if (fix.kind !== "edit") continue;
    parts.push(source.slice(cursor, fix.start), fix.replacement);
    cursor = fix.end;
  }
  parts.push(source.slice(cursor));
  return parts.join("");
}
