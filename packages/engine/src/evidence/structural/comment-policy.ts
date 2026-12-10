import { type Node, traverseFast } from "@babel/types";

type PolicyTarget = "call" | "import";

type PolicyEvidence = {
  kind: PolicyTarget;
  name: string;
  line: number;
  column: number;
};

export type PolicyFix = {
  kind: "manual";
  strategy: "enforce-policy";
  instruction: string;
  evidence: PolicyEvidence[];
};

function calleeName(callee: Node): string | undefined {
  const names: string[] = [];
  let node = callee;
  while (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") {
    if (!node.computed && node.property.type === "Identifier") names.push(node.property.name);
    else return undefined;
    node = node.object;
  }
  if (node.type === "Identifier") names.push(node.name);
  else if (node.type === "ThisExpression") names.push("this");
  else return undefined;
  return names.reverse().join(".");
}

export function indexPolicyEvidence(program: Node) {
  const facts = new Map<string, PolicyEvidence>();
  const add = (kind: PolicyTarget, name: string, node: Node) => {
    const loc = node.loc?.start;
    const key = `${kind}:${name}`;
    if (loc && !facts.has(key))
      facts.set(key, { kind, name, line: loc.line, column: loc.column + 1 });
  };
  traverseFast(program, (node) => {
    switch (node.type) {
      case "CallExpression":
      case "OptionalCallExpression": {
        const name = calleeName(node.callee);
        if (name) add("call", name, node.callee);
        const arg = node.arguments[0];
        if (
          (name === "require" || node.callee.type === "Import") &&
          arg?.type === "StringLiteral"
        ) {
          add("import", arg.value, arg);
        }
        break;
      }
      case "ImportDeclaration":
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration":
      case "ImportExpression":
        if (node.source?.type === "StringLiteral") add("import", node.source.value, node.source);
        break;
      case "TSExternalModuleReference":
        add("import", node.expression.value, node.expression);
        break;
    }
  });
  return facts;
}

const reference = /([`'"]?[\w$@.:/-]*[\w$/-](?:\(\))?[`'"]?)(?=[\s,;.]|$)/.source;
const policyChoices = new RegExp(
  `^(?:always\\s+)?(?:use|call|import(?:\\s+from)?)\\s+${reference}\\s*,?\\s*(?:instead of|rather than|not)\\s+${reference}`,
  "i",
);
const policyBan = new RegExp(
  `^(?:never|do not|don['’]t)\\s+(?:call|use|import(?:\\s+from)?)\\s+${reference}`,
  "i",
);
const followupChoice = new RegExp(`(?:^|[;.,]\\s+|\\s+instead,?\\s+)use\\s+${reference}`, "i");
const requiredChoice = new RegExp(
  `^(?:always|only)\\s+(?:call|use|import(?:\\s+from)?)\\s+${reference}`,
  "i",
);
const callName = /^[$A-Z_][$\w]*(?:\.[$A-Z_][$\w]*)*$/i;
const unwrap = (ref?: string) => ref?.replace(/^[`'"]|[`'"]$/g, "").replace(/\(\)$/, "");

export function commentPolicy(
  text: string,
  facts: ReadonlyMap<string, PolicyEvidence>,
): PolicyFix | undefined {
  const choices = policyChoices.exec(text);
  const ban = choices ? null : policyBan.exec(text);
  const required = choices || ban ? null : requiredChoice.exec(text);
  const preferredRef = choices?.[1] ?? (ban ? followupChoice.exec(text)?.[1] : required?.[1]);
  const forbiddenRef = choices?.[2] ?? ban?.[1];
  const preferred = unwrap(preferredRef);
  const forbidden = unwrap(forbiddenRef);
  if ((!preferred && !forbidden) || preferred === forbidden) return undefined;

  const kind = /^(?:(?:always|only|never|do not|don['’]t)\s+)?import\b/i.test(text)
    ? "import"
    : "call";
  const evidence: PolicyEvidence[] = [];
  for (const [name, raw] of [
    [forbidden, forbiddenRef],
    [preferred, preferredRef],
  ]) {
    if (!name || !raw) continue;
    if (kind === "call" && !callName.test(name)) return undefined;
    const finding = facts.get(`${kind}:${name}`);
    if (finding) evidence.push(finding);
    else if (
      !/[`'".(/]/.test(raw) &&
      !/^(?:always |only |never |do not |don['’]t )?(?:call|import)\b/i.test(text)
    ) {
      return undefined;
    }
  }
  if (!evidence.length) return undefined;
  const target = kind === "import" ? "import-boundary" : "lint";
  let instruction: string;
  if (preferred && forbidden) {
    instruction = `Confirm the scope, then add a scoped ${target} rule that rejects \`${forbidden}\` and tells contributors to use \`${preferred}\`. Verify both examples before removing the comment.`;
  } else if (preferred) {
    instruction = `Make \`${preferred}\` the supported entry point in this scope. Once alternatives and exceptions are confirmed, enforce that boundary with a scoped ${target} rule and remove the comment.`;
  } else {
    instruction = `Confirm whether \`${forbidden}\` should be disallowed here. If so, enforce it with a scoped ${target} rule whose diagnostic names the supported alternative, then remove the comment.`;
  }
  return { kind: "manual", strategy: "enforce-policy", instruction, evidence };
}
