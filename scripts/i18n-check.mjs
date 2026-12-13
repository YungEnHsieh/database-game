#!/usr/bin/env node
// v2.33: interface text lives in packages/client/src/i18n/. This check fails when a
// string literal, template-literal chunk or JSX text node under packages/client/src
// or packages/shared/src contains a Han character, outside the allow-list.
// Comments are not tokens in the AST, so they never count.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const SCAN = ['packages/client/src', 'packages/shared/src'];
const ALLOW = new Set([
  'packages/client/src/i18n/zh-TW.ts',
  'packages/client/src/i18n/invite.zh-TW.ts', // docs/SPEC-invite-page.md §1.8: the invite page's own dictionary
  'packages/client/src/i18n/index.ts', // LOCALE_NAMES: 「繁體中文」
]);
const HAN = /\p{Script=Han}/u;

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === 'node_modules' || name === 'dist') continue;
      yield* walk(p);
    } else if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) yield p;
  }
}

const hits = [];
for (const base of SCAN) {
  for (const file of walk(join(root, base))) {
    const rel = relative(root, file).split(sep).join('/');
    if (ALLOW.has(rel) || rel.split('/').includes('test')) continue;
    const text = readFileSync(file, 'utf8');
    const kind = rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, kind);
    const visit = (node) => {
      let s;
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) s = node.text;
      else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) s = node.text;
      else if (ts.isJsxText(node)) s = node.text;
      if (s !== undefined && HAN.test(s)) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        hits.push(`${rel}:${line + 1}: ${s.trim().slice(0, 60)}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
}

if (hits.length) {
  console.error(`i18n:check — ${hits.length} hard-coded Han string(s); move them into packages/client/src/i18n/:`);
  for (const h of hits) console.error('  ' + h);
  process.exit(1);
}
console.log('i18n:check ok — no hard-coded Han strings outside packages/client/src/i18n/');
