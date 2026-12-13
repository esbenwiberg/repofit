import { parse } from "@babel/parser";
import * as t from "@babel/types";

type Poll = t.ForStatement | t.WhileStatement | t.DoWhileStatement;

function terms(test: t.Expression): t.Expression[] {
  return t.isLogicalExpression(test, { operator: "&&" })
    ? [...terms(test.left), ...terms(test.right)]
    : [test];
}

function exits(statement: t.Statement, catchesThrows: boolean): boolean {
  if (t.isBlockStatement(statement))
    return statement.body.some((child) => exits(child, catchesThrows));
  return (
    t.isBreakStatement(statement) ||
    t.isReturnStatement(statement) ||
    (!catchesThrows && t.isThrowStatement(statement))
  );
}

// Only direct identity initializers. Keep transformations, assertion arguments
// and other calls on the same line visible.
function fixtureIdentity(call: t.CallExpression, parents: t.TraversalAncestors): boolean {
  if (
    call.arguments.length ||
    !(
      t.isIdentifier(call.callee, { name: "randomUUID" }) ||
      t.matchesPattern(call.callee, "crypto.randomUUID")
    )
  )
    return false;
  const parent = parents.at(-1)?.node;
  let key: t.Node | undefined;
  if (t.isVariableDeclarator(parent) && parent.init === call) key = parent.id;
  if (t.isAssignmentPattern(parent) && parent.right === call) key = parent.left;
  if (t.isObjectProperty(parent) && !parent.computed && parent.value === call) {
    for (let i = parents.length - 3; i >= 0; i--) {
      const owner = parents[i]?.node;
      if (t.isStatement(owner) || t.isFunction(owner)) break;
      if (
        t.isCallExpression(owner) &&
        (t.isIdentifier(owner.callee, { name: "expect" }) ||
          t.isIdentifier(owner.callee, { name: "assert" }) ||
          (t.isMemberExpression(owner.callee) &&
            (t.isIdentifier(owner.callee.object, { name: "assert" }) ||
              (t.isIdentifier(owner.callee.property) &&
                /^to[A-Z]/.test(owner.callee.property.name)))))
      )
        return false;
    }
    key = parent.key;
  }
  return (
    t.isIdentifier(key) &&
    /^(?:id|ID|nonce|uuid|[a-zA-Z_$][\w$]*(?:Id|ID|Nonce|Uuid|UUID|_id))$/.test(key.name)
  );
}

// Require both a finite retry budget and a separate condition for stopping early.
function pollingDelay(loop: Poll, container: t.Node | undefined, mask: (node: t.Node) => void) {
  const body = t.isBlockStatement(loop.body) ? loop.body.body : [loop.body];
  const last = body.at(-1);
  if (!t.isExpressionStatement(last) || !t.isAwaitExpression(last.expression)) return;
  const wait = last.expression.argument;
  let delay: t.Identifier | undefined;
  if (
    t.isCallExpression(wait) &&
    t.isMemberExpression(wait.callee) &&
    t.isIdentifier(wait.callee.property, { name: "waitForTimeout" })
  ) {
    delay = wait.callee.property;
  } else if (t.isNewExpression(wait) && t.isIdentifier(wait.callee, { name: "Promise" })) {
    const executor = wait.arguments[0];
    if (
      t.isArrowFunctionExpression(executor) &&
      t.isCallExpression(executor.body) &&
      t.isIdentifier(executor.body.callee, { name: "setTimeout" })
    )
      delay = executor.body.callee;
  }
  if (!delay) return;

  const update = t.isForStatement(loop) ? loop.update : null;
  const counter =
    t.isUpdateExpression(update, { operator: "++" }) && t.isIdentifier(update.argument)
      ? update.argument.name
      : undefined;
  let bounded = false;
  let conditional = false;
  const clocks: t.Node[] = [];
  function inspect(test: t.Expression, stop: boolean) {
    if (
      t.isBinaryExpression(test) &&
      (stop ? [">", ">=", "==="] : ["<", "<="]).includes(test.operator)
    ) {
      if (counter && t.isIdentifier(test.left, { name: counter })) {
        bounded = true;
        return;
      }
      const time = t.isBinaryExpression(test.left, { operator: "-" }) ? test.left.left : test.left;
      if (t.isCallExpression(time) && t.matchesPattern(time.callee, "Date.now")) {
        bounded = true;
        clocks.push(time.callee);
        if (
          time === test.left &&
          t.isIdentifier(test.right) &&
          (t.isBlockStatement(container) || t.isProgram(container))
        ) {
          const previous = container.body[container.body.indexOf(loop) - 1];
          if (t.isVariableDeclaration(previous, { kind: "const" })) {
            for (const { id, init } of previous.declarations) {
              if (
                t.isIdentifier(id, { name: test.right.name }) &&
                t.isBinaryExpression(init, { operator: "+" }) &&
                t.isCallExpression(init.left) &&
                t.matchesPattern(init.left.callee, "Date.now")
              )
                clocks.push(init.left.callee);
            }
          }
        }
        return;
      }
    }
    if (!t.isLiteral(test)) conditional = true;
  }
  if (loop.test) for (const test of terms(loop.test)) inspect(test, false);
  function guards(statement: t.Statement, catchesThrows: boolean) {
    if (t.isIfStatement(statement) && exits(statement.consequent, catchesThrows))
      inspect(statement.test, true);
    // A catch can turn a throwing guard into another retry.
    if (t.isTryStatement(statement))
      for (const child of statement.block.body)
        guards(child, catchesThrows || Boolean(statement.handler));
    if (
      !catchesThrows &&
      t.isExpressionStatement(statement) &&
      t.isCallExpression(statement.expression) &&
      t.matchesPattern(statement.expression.callee, "assert.ok")
    ) {
      const arg = statement.expression.arguments[0];
      if (t.isExpression(arg)) for (const test of terms(arg)) inspect(test, false);
    }
  }
  for (const statement of body) guards(statement, false);
  if (bounded && conditional) {
    mask(delay);
    for (const clock of clocks) mask(clock);
  }
}

// Match a timer whose only action is terminating a process. A callback
// that also resolves a promise can be an actual sleep and stays visible.
function processDeadline(node: t.CallExpression): boolean {
  const callback = node.arguments[0];
  if (!t.isArrowFunctionExpression(callback) && !t.isFunctionExpression(callback)) return false;
  let action: t.Node = callback.body;
  if (t.isBlockStatement(action)) {
    const [statement] = action.body;
    if (action.body.length !== 1 || !t.isExpressionStatement(statement)) return false;
    action = statement.expression;
  }
  if (!t.isCallExpression(action)) return false;
  const { callee, arguments: args } = action;
  if (
    (t.isIdentifier(callee, { name: "abort" }) ||
      t.matchesPattern(callee, "process.stdin.destroy")) &&
    args.length === 1 &&
    t.isNewExpression(args[0]) &&
    t.isIdentifier(args[0].callee, { name: "Error" })
  )
    return true;
  if (
    t.isMemberExpression(callee) &&
    !callee.computed &&
    t.isIdentifier(callee.property, { name: "kill" })
  ) {
    const signal = args[t.isIdentifier(callee.object, { name: "process" }) ? 1 : 0];
    return !signal || (t.isStringLiteral(signal) && /^(SIGKILL|SIGTERM)$/.test(signal.value));
  }
  return (
    t.isIdentifier(callee) &&
    /^signal/i.test(callee.name) &&
    t.isStringLiteral(args[0]) &&
    /^(SIGKILL|SIGTERM)$/.test(args[0].value)
  );
}

/** Mask individual calls in the SDK's line-preserving text, never an entire line or file. */
export function maskControlledTiming(path: string, source: string, code: string): string {
  if (
    !/\.[cm]?[jt]sx?$/i.test(path) ||
    !/\b(?:setTimeout|waitForTimeout|useFakeTimers|randomUUID)\b/.test(code)
  )
    return code;
  const chars = code.split("");
  function mask(node: t.Node) {
    if (node.start != null && node.end != null)
      for (let i = node.start; i < node.end; i++) if (chars[i] !== "\n") chars[i] = " ";
  }
  try {
    const ast = parse(source, {
      sourceType: "unambiguous",
      plugins: [
        "decorators-legacy",
        ...(/\.[cm]?ts$/i.test(path) ? [] : ["jsx" as const]),
        "typescript",
      ],
    });
    // Block-local setup also applies to nested callbacks, but not to a sibling test.
    let clock = { timers: false, frozen: false };
    const scopes: (typeof clock)[] = [];
    t.traverse(ast, {
      enter(node, parents) {
        if (t.isBlockStatement(node)) {
          scopes.push(clock);
          clock = { ...clock };
        }
        if (
          clock.frozen &&
          t.isNewExpression(node) &&
          t.isIdentifier(node.callee, { name: "Date" }) &&
          node.arguments.length === 0
        )
          mask(node.callee);
        if (t.isForStatement(node) || t.isWhileStatement(node) || t.isDoWhileStatement(node))
          pollingDelay(node, parents.at(-1)?.node, mask);
        if (!t.isCallExpression(node)) return;
        const callee = node.callee;
        if (fixtureIdentity(node, parents)) mask(callee);
        if (
          t.isMemberExpression(callee) &&
          t.isIdentifier(callee.object) &&
          ["vi", "jest"].includes(callee.object.name) &&
          t.isIdentifier(callee.property) &&
          t.isExpressionStatement(parents.at(-1)?.node) &&
          (t.isBlockStatement(parents.at(-2)?.node) || t.isProgram(parents.at(-2)?.node))
        ) {
          if (
            callee.property.name === "useFakeTimers" ||
            callee.property.name === "useRealTimers"
          ) {
            clock.timers = callee.property.name === "useFakeTimers" && node.arguments.length === 0;
            clock.frozen = false;
          }
          if (callee.property.name === "setSystemTime" && clock.timers)
            clock.frozen = node.arguments.length > 0;
        }
        if (clock.frozen && t.matchesPattern(callee, "Date.now")) mask(callee);
        if (
          t.isIdentifier(callee, { name: "setTimeout" }) ||
          t.matchesPattern(callee, "window.setTimeout") ||
          t.matchesPattern(callee, "globalThis.setTimeout")
        ) {
          if (clock.timers || processDeadline(node)) mask(callee);
        }
      },
      exit(node) {
        if (t.isBlockStatement(node)) clock = scopes.pop() ?? clock;
      },
    });
    return chars.join("");
  } catch {
    // When parsing fails, retain all the original warnings.
    return code;
  }
}
