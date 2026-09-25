import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourcePath = path.join(root, 'src', 'client.js');
const outputPath = path.join(root, 'lib', 'client.js');

let source = await readFile(sourcePath, 'utf8');
source = source
  .replace("import React from 'react';", "const React = require('react');")
  .replace('export const inject =', 'const inject =')
  .replace('export async function createTempChat(', 'async function createTempChat(')
  .replace('export function useStore(', 'function useStore(')
  .replace('export function useSessions(', 'function useSessions(')
  .replace('export function setPriority(', 'function setPriority(')
  .replace('export function markTemp(', 'function markTemp(')
  .replace('export function PriorityBrowser(', 'function PriorityBrowser(')
  .replace('export function apply(ctx)', 'function apply(ctx)');

if (/\bexport\s/.test(source)) {
  throw new Error('build-client: неподдерживаемый ESM export остался в исходнике');
}

const bundled = `// Сгенерировано scripts/build-client.mjs из src/client.js. Не редактируйте вручную.
window.__ModuleLoader__.load({ id: 'dsh-plugin-chat-organizer', factory: (require) => {
  const module = { exports: {} };
  const exports = module.exports;
${source}
  exports.apply = apply;
  exports.inject = inject;
  return module.exports;
} });
`;

await writeFile(outputPath, bundled, 'utf8');
