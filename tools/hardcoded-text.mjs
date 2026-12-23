#!/usr/bin/env node
/**
 * Find interface text written into the web client's code instead of read from the resources.
 *
 *   node tools/hardcoded-text.mjs [--json] [file.ts …]
 *
 * The words belong in `apps/localization/messages`; code asks for them by key. This reads every source
 * file with the TypeScript parser and reports each string that reaches the page as text: assigned to
 * `textContent`, `placeholder`, `title` or an ARIA label, appended as a text node, passed to `alert`,
 * `confirm` or `prompt`, or passed to any function — in this file or another — whose parameter ends up
 * in one of those places (the per-file `node(tag, text)` helpers are found this way, not listed).
 *
 * What counts as text is anything with a word in it, apart from a few universal tokens (units, file
 * formats, "SHA-256"). Punctuation and separators such as " · " are not words and are allowed.
 *
 * A string that must stay in code — the startup failure screen shown when the resources themselves
 * could not load — is marked `i18n-exempt` in a comment on the line or the declaration above.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const ts = createRequire(join(repo, "package.json"))("typescript");
const SOURCE = join(repo, "apps", "web", "src");

/** Words that read the same in every language this interface speaks. */
const UNIVERSAL = new Set([
  "px", "ms", "s", "B", "KB", "MB", "GB", "TB", "KiB", "MiB", "GiB", "TiB", "Hz", "kHz", "dB", "km", "m", "cm", "mm",
  "SHA-256", "SHA", "JSON", "CSV", "TSV", "PDF", "PNG", "JPEG", "SVG", "XLSX", "URL", "API", "ID", "UTC", "GMT",
  "Imbra", "MD", "TWT", "TVD", "LAS", "SEG-Y", "GeoTIFF", "RGB", "UTF-8", "HTTP", "HTTPS", "3D", "2D", "1D", "vs",
  "e", "x", "N", "S", "E", "W", "NE", "NW", "SE", "SW", "Esc", "Enter", "Shift", "Ctrl", "Alt", "Cmd", "Tab",
]);

const TEXT_PROPERTIES = new Set(["textContent", "innerText", "placeholder", "title", "ariaLabel", "ariaDescription", "alt", "ariaValueText", "ariaRoleDescription", "ariaPlaceholder"]);
const TEXT_ATTRIBUTES = new Set(["aria-label", "aria-description", "aria-roledescription", "aria-valuetext", "aria-placeholder", "title", "placeholder", "alt"]);
const APPENDERS = new Set(["append", "prepend", "replaceChildren", "before", "after", "replaceWith", "createTextNode"]);
const DIALOGS = new Set(["alert", "confirm", "prompt"]);

/** Does this literal text contain a word somebody would translate? */
export function hasWords(text) {
  // A message key ("library.addFolder") is how text is asked for, not text.
  if (/^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/.test(text)) return false;
  const words = text.match(/\p{L}[\p{L}'’-]*/gu) ?? [];
  return words.some((word) => word.length >= 2 && !UNIVERSAL.has(word));
}

function exempt(sourceFile, node) {
  const text = sourceFile.getFullText();
  const lineStart = text.lastIndexOf("\n", node.getStart(sourceFile)) + 1;
  const lineEnd = text.indexOf("\n", node.getStart(sourceFile));
  if (/i18n-exempt/.test(text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd))) return true;
  // A declaration whose leading comment says so exempts everything inside it.
  for (let at = node; at !== undefined; at = at.parent) {
    if (ts.isVariableStatement(at) || ts.isFunctionDeclaration(at) || ts.isClassDeclaration(at) || ts.isMethodDeclaration(at)) {
      const comments = ts.getLeadingCommentRanges(text, at.getFullStart()) ?? [];
      if (comments.some((range) => /i18n-exempt/.test(text.slice(range.pos, range.end)))) return true;
    }
  }
  return false;
}

/**
 * The literal text an expression can produce, as [node, text] pairs.
 *
 * Looks through conditionals, `+`, `||`/`??`, arrays and `.join()`, and — given a resolver — into what a
 * local function returns (a label map such as `({ indexed: "Ready" })[state]`), what a passthrough such as
 * `errorMessage(error, "Could not read this folder")` hands back, and the literal a `const` was given.
 */
function literalsIn(expression, context = null, depth = 0) {
  const out = [];
  const seen = new Set();
  const visit = (node, level) => {
    if (node === undefined || level > 6) return;
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression?.(node)) return visit(node.expression, level);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return out.push([node, node.text]);
    if (ts.isTemplateExpression(node)) {
      const text = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" ");
      out.push([node, text]);
      for (const span of node.templateSpans) visit(span.expression, level);
      return;
    }
    if (ts.isConditionalExpression(node)) return visit(node.whenTrue, level), visit(node.whenFalse, level);
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.PlusToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) return visit(node.left, level), visit(node.right, level);
      return;
    }
    if (ts.isArrayLiteralExpression(node)) return node.elements.forEach((e) => visit(e, level));
    if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) if (ts.isPropertyAssignment(property)) visit(property.initializer, level);
      return;
    }
    if (ts.isElementAccessExpression(node)) return visit(node.expression, level);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ["join", "trim", "toUpperCase", "toLowerCase", "filter", "slice", "concat", "flat"].includes(node.expression.name.text)) {
      return visit(node.expression.expression, level);
    }
    if (context === null) return;
    if (ts.isIdentifier(node)) {
      const initializer = context.constant(node);
      if (initializer !== undefined && !seen.has(initializer)) {
        seen.add(initializer);
        visit(initializer, level + 1);
      }
      return;
    }
    if (ts.isCallExpression(node)) {
      const target = context.resolve(node);
      if (target === undefined || seen.has(target)) return;
      seen.add(target);
      for (const returned of context.returns(target)) visit(returned, level + 1);
      for (const index of context.passthrough.get(target) ?? []) if (node.arguments[index]) visit(node.arguments[index], level + 1);
    }
  };
  visit(expression, depth);
  return out;
}

/** What a function can return: its expression body, or every `return` in its own body. */
function returnsOf(fn) {
  if (fn.body === undefined) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const found = [];
  const walk = (node) => {
    if (node !== fn.body && (ts.isFunctionLike(node))) return;
    if (ts.isReturnStatement(node) && node.expression) found.push(node.expression);
    ts.forEachChild(node, walk);
  };
  walk(fn.body);
  return found;
}

const calleeName = (call) =>
  ts.isIdentifier(call.expression) ? call.expression.text
    : ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text
      : undefined;

const functionOf = (node) =>
  ts.isFunctionDeclaration(node) ? node
    : ts.isVariableDeclaration(node) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) ? node.initializer
      : undefined;

/**
 * Which function a call reaches, the way the language resolves it: the nearest enclosing scope that
 * declares the name, a method on the enclosing class for `this.name()`, or the export of the module it
 * was imported from. Two files' `el()` helpers take their arguments in different orders, so matching
 * by name alone reads a class name as text.
 */
function resolver(sourceFiles) {
  const byPath = new Map(sourceFiles.map((sf) => [sf.fileName, sf]));
  const declared = (container, name) => {
    const statements = ts.isSourceFile(container) || ts.isBlock(container) || ts.isModuleBlock(container) ? container.statements : null;
    if (statements === null) return undefined;
    for (const statement of statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement;
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name) && declaration.name.text === name && functionOf(declaration)) return functionOf(declaration);
        }
      }
    }
    return undefined;
  };
  const imported = (sourceFile, name) => {
    for (const statement of sourceFile.statements) {
      if (!ts.isImportDeclaration(statement) || !statement.importClause?.namedBindings || !ts.isNamedImports(statement.importClause.namedBindings)) continue;
      const specifier = statement.moduleSpecifier.text;
      if (!specifier.startsWith(".")) continue;
      for (const element of statement.importClause.namedBindings.elements) {
        if (element.name.text !== name) continue;
        const target = byPath.get(join(sourceFile.fileName, "..", specifier.replace(/\.js$/, ".ts")));
        return target === undefined ? undefined : declared(target, (element.propertyName ?? element.name).text);
      }
    }
    return undefined;
  };
  const constant = (identifier) => {
    const name = identifier.text;
    for (let at = identifier.parent; at !== undefined; at = at.parent) {
      const statements = ts.isSourceFile(at) || ts.isBlock(at) || ts.isModuleBlock(at) ? at.statements : null;
      if (statements === null) continue;
      for (const statement of statements) {
        if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name) && declaration.name.text === name && declaration.initializer && !functionOf(declaration)) return declaration.initializer;
        }
      }
    }
    return undefined;
  };
  const resolve = (call) => {
    const sourceFile = call.getSourceFile();
    if (ts.isPropertyAccessExpression(call.expression) && call.expression.expression.kind === ts.SyntaxKind.ThisKeyword) {
      const name = call.expression.name.text;
      for (let at = call.parent; at !== undefined; at = at.parent) {
        if (ts.isClassLike(at)) {
          const member = at.members.find((m) => ts.isMethodDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === name);
          if (member) return member;
          const property = at.members.find((m) => ts.isPropertyDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === name && m.initializer && (ts.isArrowFunction(m.initializer) || ts.isFunctionExpression(m.initializer)));
          return property?.initializer;
        }
      }
      return undefined;
    }
    if (!ts.isIdentifier(call.expression)) return undefined;
    const name = call.expression.text;
    for (let at = call.parent; at !== undefined; at = at.parent) {
      const found = declared(at, name);
      if (found !== undefined) return found;
    }
    return imported(sourceFile, name);
  };
  return { resolve, constant };
}

/** Which parameters of each function reach a text sink, found to a fixpoint across files. */
function sinkParameters(sourceFiles, resolve, passthrough) {
  const sinks = new Map(); // function node → Set(index)
  const functions = [];
  for (const sourceFile of sourceFiles) {
    const visit = (node) => {
      const fn = ts.isMethodDeclaration(node) ? node : functionOf(node) ?? (ts.isPropertyDeclaration(node) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) ? node.initializer : undefined);
      if (fn !== undefined && fn.body !== undefined) functions.push(fn);
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  for (let changed = true, round = 0; changed && round < 10; round += 1) {
    changed = false;
    for (const fn of functions) {
      const parameters = fn.parameters.map((p) => (ts.isIdentifier(p.name) ? p.name.text : null));
      const reaches = (expression) => {
        const found = new Set();
        const look = (node) => {
          if (node === undefined) return;
          if (ts.isIdentifier(node) && parameters.includes(node.text)) found.add(parameters.indexOf(node.text));
          else if (ts.isConditionalExpression(node)) look(node.whenTrue), look(node.whenFalse);
          else if (ts.isBinaryExpression(node) && [ts.SyntaxKind.PlusToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) look(node.left), look(node.right);
          else if (ts.isTemplateExpression(node)) node.templateSpans.forEach((span) => look(span.expression));
          else if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) look(node.expression);
          else if (ts.isArrayLiteralExpression(node)) node.elements.forEach(look);
          else if (ts.isSpreadElement(node)) look(node.expression);
        };
        look(expression);
        return found;
      };
      const mark = (indexes) => {
        const held = sinks.get(fn) ?? new Set();
        for (const index of indexes) {
          if (!held.has(index)) {
            held.add(index);
            changed = true;
          }
        }
        if (held.size > 0) sinks.set(fn, held);
      };
      const walk = (node) => {
        if (node !== fn && (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isMethodDeclaration(node))) {
          // A nested function's own parameters are its own; the outer parameters it closes over still count.
        }
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
          && ts.isPropertyAccessExpression(node.left) && TEXT_PROPERTIES.has(node.left.name.text)) mark(reaches(node.right));
        if (ts.isCallExpression(node)) {
          const callee = calleeName(node);
          if (callee === "setAttribute" && node.arguments.length === 2 && ts.isStringLiteral(node.arguments[0]) && TEXT_ATTRIBUTES.has(node.arguments[0].text)) mark(reaches(node.arguments[1]));
          else if (callee !== undefined && (APPENDERS.has(callee) || DIALOGS.has(callee))) node.arguments.forEach((a) => mark(reaches(a)));
          else {
            const target = resolve(node);
            if (target !== undefined && target !== fn && sinks.has(target)) {
              for (const index of sinks.get(target)) if (node.arguments[index]) mark(reaches(node.arguments[index]));
            }
          }
        }
        ts.forEachChild(node, walk);
      };
      walk(fn.body);
      // A parameter the function hands back is a passthrough: text given to it comes out of the call.
      const through = new Set();
      for (const returned of returnsOf(fn)) for (const index of reaches(returned)) through.add(index);
      const held = passthrough.get(fn) ?? new Set();
      for (const index of through) if (!held.has(index)) { held.add(index); changed = true; }
      if (held.size > 0) passthrough.set(fn, held);
    }
  }
  return sinks;
}

export function scan(files) {
  return scanSourceFiles(files.map((file) => ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true)));
}

/** The same, over source files somebody already parsed; each finding also carries its `node`. */
export function scanSourceFiles(sourceFiles) {
  const { resolve, constant } = resolver(sourceFiles);
  const passthrough = new Map();
  const sinks = sinkParameters(sourceFiles, resolve, passthrough);
  const context = { resolve, constant, passthrough, returns: returnsOf };
  const findings = [];
  const reported = new Set();
  for (const sourceFile of sourceFiles) {
    const report = (expression, how) => {
      for (const [node, text] of literalsIn(expression, context)) {
        const where = `${node.getSourceFile().fileName}:${node.getStart()}`;
        if (reported.has(where)) continue;
        reported.add(where);
        const home = node.getSourceFile();
        if (!hasWords(text) || exempt(home, node)) continue;
        const { line, character } = home.getLineAndCharacterOfPosition(node.getStart(home));
        findings.push({ file: relative(repo, home.fileName), line: line + 1, column: character + 1, how, text, node });
      }
    };
    const visit = (node) => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left)) {
        const property = node.left.name.text;
        if (TEXT_PROPERTIES.has(property)) report(node.right, `.${property} =`);
      }
      if (ts.isCallExpression(node)) {
        const callee = calleeName(node);
        if (callee === "setAttribute" && node.arguments.length === 2 && ts.isStringLiteral(node.arguments[0]) && TEXT_ATTRIBUTES.has(node.arguments[0].text)) {
          report(node.arguments[1], `setAttribute("${node.arguments[0].text}")`);
        } else if (callee !== undefined && (APPENDERS.has(callee) || DIALOGS.has(callee))) {
          node.arguments.forEach((argument) => report(argument, `${callee}()`));
        } else {
          const target = resolve(node);
          if (target !== undefined && sinks.has(target)) {
            for (const index of sinks.get(target)) if (node.arguments[index]) report(node.arguments[index], `${callee}() argument ${index + 1}`);
          }
        }
      }
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Option" && node.arguments?.[0]) {
        report(node.arguments[0], "new Option()");
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return findings;
}

export function webSources() {
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts") ? [join(dir, entry.name)] : []);
  return walk(SOURCE).sort();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const named = args.filter((a) => !a.startsWith("--"));
  const all = webSources();
  // Helpers are found across every file, so a named subset is still scanned with the whole picture.
  const findings = scan(all).filter((f) => named.length === 0 || named.some((n) => f.file.endsWith(n)));
  if (json) {
    console.log(JSON.stringify(findings.map(({ node, ...rest }) => rest), null, 2));
  } else {
    const byFile = new Map();
    for (const finding of findings) byFile.set(finding.file, [...(byFile.get(finding.file) ?? []), finding]);
    for (const [file, list] of [...byFile].sort((a, b) => b[1].length - a[1].length)) {
      console.log(`${file} — ${list.length}`);
      if (named.length > 0) for (const f of list) console.log(`  ${f.line}:${f.column}  ${f.how}  ${JSON.stringify(f.text)}`);
    }
    console.log(`${findings.length} hard-coded interface string(s) in ${byFile.size} file(s)`);
  }
}
