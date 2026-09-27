import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// purity.js инлайнится в бандл ПЕРЕД клиентским кодом: тесты из test/ гоняют
// ровно тот же код, который грузится в браузер (единственная реализация).
let purity = await readFile(path.join(root, 'src', 'purity.js'), 'utf8');
purity = purity
  .replace(/export async function /g, 'async function ')
  .replace(/export const /g, 'const ')
  .replace(/export function /g, 'function ');

let source = await readFile(path.join(root, 'src', 'client.js'), 'utf8');
for (const replacement of [
  ["import React from 'react';", "const React = require('react');"],
  ["import {\n  emptyPriorityListMessage,\n  filterVisibleSessions,\n  finishTempRootDraftSave,\n  mutateAndConfirm,\n  PRIORITY_LEVELS,\n  pruneSessionMetadata,\n} from './purity.js';", ''],
  ['export const inject =', 'const inject ='],
  ['export async function createTempChat(', 'async function createTempChat('],
  ['export function useStore(', 'function useStore('],
  ['export function useSessions(', 'function useSessions('],
  ['export function useWorkspaces(', 'function useWorkspaces('],
  ['export function setPriority(', 'function setPriority('],
  ['export function setPriorityOrder(', 'function setPriorityOrder('],
  ['export function SessionRow(', 'function SessionRow('],
  ['export async function forkSessionSafely(', 'async function forkSessionSafely('],
  ['export function PriorityBrowser(', 'function PriorityBrowser('],
  ['export function apply(ctx)', 'function apply(ctx)'],
]) {
  if (!source.includes(replacement[0])) {
    throw new Error(`build-client: ожидаемый фрагмент не найден: ${replacement[0]}`);
  }
  source = source.replace(replacement[0], replacement[1]);
}

const combined = purity + '\n' + source;
if (/\bexport\s/.test(combined)) {
  throw new Error('build-client: неподдерживаемый ESM export остался в исходниках');
}

const outputPath = path.join(root, 'lib', 'client.js');
const bundled = `// Сгенерировано scripts/build-client.mjs из src/purity.js + src/client.js.
// Не редактируйте вручную.
window.__ModuleLoader__.load({ id: 'dsh-plugin-chat-organizer', factory: (require) => {
  const module = { exports: {} };
  const exports = module.exports;
${combined}
  exports.apply = apply;
  exports.inject = inject;
  return module.exports;
} });
`;

await writeFile(outputPath, bundled, 'utf8');
