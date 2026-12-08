import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');

/**
 * Collect all reachable local ES module files starting from entryFile,
 * returning them in topological order (dependencies first).
 */
function collectModules(entryFile) {
  const visited = new Set();
  const ordered = [];

  function visit(absPath) {
    const norm = path.resolve(absPath);
    if (visited.has(norm)) return;
    visited.add(norm);

    const code = fs.readFileSync(norm, 'utf8');
    const importRe = /^\s*import\s+(?:[\s\S]*?)\s+from\s+['"](.+?)['"];?\s*$/gm;
    let match;
    while ((match = importRe.exec(code)) !== null) {
      const spec = match[1];
      if (!spec.startsWith('.')) {
        throw new Error(`External import "${spec}" not allowed in offline bundle (${norm})`);
      }
      const depPath = path.resolve(path.dirname(norm), spec);
      visit(depPath);
    }
    ordered.push({ absPath: norm, relId: path.relative(SRC, norm).replace(/\\/g, '/'), code });
  }

  visit(entryFile);
  return ordered;
}

/**
 * Rewrite an ES module's import/export statements into a lightweight CommonJS-like
 * module factory for zero-dependency offline browser execution (works over file://).
 */
function transpileModule(absPath, code) {
  const resolveRel = (spec) =>
    path.relative(SRC, path.resolve(path.dirname(absPath), spec)).replace(/\\/g, '/');

  let out = code;

  // Handle: import * as ns from './mod.js';
  out = out.replace(
    /^\s*import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+['"](.+?)['"];?\s*$/gm,
    (_, ns, spec) => `const ${ns} = __require(${JSON.stringify(resolveRel(spec))});`
  );

  // Handle: import { a, b as c } from './mod.js'; (including multiline)
  out = out.replace(
    /^\s*import\s*\{([\s\S]*?)\}\s*from\s+['"](.+?)['"];?\s*$/gm,
    (_, bindings, spec) => {
      const mapped = bindings
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((part) => {
          const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);
          return asMatch ? `${asMatch[1]}: ${asMatch[2]}` : part;
        })
        .join(', ');
      return `const { ${mapped} } = __require(${JSON.stringify(resolveRel(spec))});`;
    }
  );

  const exportedNames = [];

  // Handle: export function foo(...) / export async function foo(...)
  out = out.replace(
    /^\s*export\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)/gm,
    (_, asyncKw, name) => {
      exportedNames.push(name);
      return `${asyncKw || ''}function ${name}`;
    }
  );

  // Handle: export class Foo
  out = out.replace(/^\s*export\s+class\s+([A-Za-z_$][\w$]*)/gm, (_, name) => {
    exportedNames.push(name);
    return `class ${name}`;
  });

  // Handle: export const|let|var foo = ...
  out = out.replace(
    /^\s*export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/gm,
    (_, decl, name) => {
      exportedNames.push(name);
      return `${decl} ${name}`;
    }
  );

  // Handle: export { a, b as c };
  const explicitExports = [];
  out = out.replace(/^\s*export\s*\{([\s\S]*?)\};?\s*$/gm, (_, list) => {
    for (const part of list.split(',').map((s) => s.trim()).filter(Boolean)) {
      const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);
      if (asMatch) {
        explicitExports.push(`__exports.${asMatch[2]} = ${asMatch[1]};`);
      } else {
        explicitExports.push(`__exports.${part} = ${part};`);
      }
    }
    return '';
  });

  const exportAssigns = [
    ...exportedNames.map((n) => `__exports.${n} = ${n};`),
    ...explicitExports,
  ].join('\n');

  return `${out}\n${exportAssigns}`;
}

function bundleEntry(entryRelPath) {
  const entryAbs = path.join(SRC, entryRelPath);
  const modules = collectModules(entryAbs);
  const entryId = path.relative(SRC, entryAbs).replace(/\\/g, '/');

  const registrations = modules
    .map(({ absPath, relId, code }) => {
      const body = transpileModule(absPath, code);
      return `  __modules[${JSON.stringify(relId)}] = function(__exports, __require) {\n${body}\n  };`;
    })
    .join('\n\n');

  const bundle = `(function() {
  const __modules = Object.create(null);
  const __cache = Object.create(null);
  function __require(id) {
    if (__cache[id]) return __cache[id].exports;
    if (!__modules[id]) throw new Error('Missing bundled module: ' + id);
    const mod = { exports: {} };
    __cache[id] = mod;
    __modules[id](mod.exports, __require);
    return mod.exports;
  }
${registrations}
  __require(${JSON.stringify(entryId)});
})();`;

  return bundle.replace(/<\/script>/gi, '<\\/script>');
}

function buildTarget({ name, templatePath, entryRelPath, cssPath, outFileName }) {
  const template = fs.readFileSync(templatePath, 'utf8');
  const css = fs.readFileSync(cssPath, 'utf8');
  const js = bundleEntry(entryRelPath);

  const html = template
    .replace('/*{{STYLES}}*/', () => css)
    .replace('/*{{SCRIPT}}*/', () => js);

  fs.mkdirSync(DIST, { recursive: true });
  const outPath = path.join(DIST, outFileName);
  fs.writeFileSync(outPath, html, 'utf8');
  console.log(`Built ${name}: ${outPath} (${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KB)`);
}

buildTarget({
  name: 'Eightfold Atlas (Editor)',
  templatePath: path.join(SRC, 'editor', 'template.html'),
  entryRelPath: path.join('editor', 'app.js'),
  cssPath: path.join(SRC, 'ui', 'styles.css'),
  outFileName: 'Eightfold-Atlas.html',
});

buildTarget({
  name: 'Eightfold Campaign (Session View)',
  templatePath: path.join(SRC, 'campaign', 'template.html'),
  entryRelPath: path.join('campaign', 'app.js'),
  cssPath: path.join(SRC, 'ui', 'styles.css'),
  outFileName: 'Eightfold-Campaign.html',
});
