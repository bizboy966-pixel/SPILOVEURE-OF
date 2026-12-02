const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { parse } = require("@babel/parser");
const traverse = require("@babel/traverse").default;

const source = fs.readFileSync(
  path.join(__dirname, "../app/(app)/ads.tsx"),
  "utf8",
);
const ast = parse(source, {
  sourceType: "module",
  plugins: ["typescript", "jsx"],
});

function jsxName(element) {
  const name = element?.openingElement?.name;
  return name?.type === "JSXIdentifier" ? name.name : null;
}

function attribute(element, name) {
  return element?.openingElement?.attributes?.find(
    (item) => item.type === "JSXAttribute" && item.name.name === name,
  );
}

function attributeValue(element, name) {
  const value = attribute(element, name)?.value;
  return value?.type === "StringLiteral" ? value.value : null;
}

function descendants(node, result = []) {
  if (!node || typeof node !== "object") return result;
  if (node.type === "JSXElement") result.push(node);

  if (node.type === "JSXElement" || node.type === "JSXFragment") {
    for (const child of node.children) descendants(child, result);
  } else if (node.type === "JSXExpressionContainer") {
    descendants(node.expression, result);
  } else if (node.type === "ConditionalExpression") {
    descendants(node.consequent, result);
    descendants(node.alternate, result);
  } else if (node.type === "LogicalExpression") {
    descendants(node.left, result);
    descendants(node.right, result);
  }
  return result;
}

const allElements = [];
traverse(ast, {
  JSXElement(path) {
    allElements.push(path.node);
  },
});

test("ad comments use a keyboard-aware sheet with a separate scrolling list", () => {
  const modal = allElements.find((element) =>
    jsxName(element) === "Modal" &&
    descendants(element).some((child) => attributeValue(child, "testID") === "ad-comments-panel"),
  );
  assert.ok(modal, "the ad comments panel should be presented in a modal");

  const modalElements = descendants(modal);
  const keyboardView = modalElements.find((element) => jsxName(element) === "KeyboardAvoidingView");
  const panel = modalElements.find((element) => attributeValue(element, "testID") === "ad-comments-panel");
  const list = modalElements.find((element) => attributeValue(element, "testID") === "ad-comments-list");
  const inputRow = modalElements.find(
    (element) => attributeValue(element, "testID") === "ad-comment-composer",
  );

  assert.ok(keyboardView, "the panel should respond to the mobile keyboard");
  assert.equal(attributeValue(keyboardView, "behavior"), "padding");
  assert.ok(panel && descendants(keyboardView).includes(panel), "the sheet should sit inside the keyboard-aware view");
  assert.ok(list && descendants(panel).includes(list), "comments should live inside their own scroll view");
  assert.ok(inputRow && descendants(panel).includes(inputRow), "the composer should remain in the panel");
  assert.ok(!descendants(list).includes(inputRow), "the composer must not scroll away with comments");
  assert.ok(
    descendants(list).some((child) => attributeValue(child, "keyboardShouldPersistTaps") === "handled"),
    "comment-list taps should remain usable while the keyboard is open",
  );
});
