import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildPriorityGroups,
  dayBounds,
  dateBucketOf,
  priorityOf,
  sliceTempRoot,
  PRIORITY_LEVELS,
} from '../src/purity.js';

const NOW = new Date('2026-09-25T15:00:00').getTime();
const B = dayBounds(NOW);
const ago = (days, hourOffset = 0) => B.todayStart - days * 86400000 + hourOffset;

const sess = (id, updatedAt, extra = {}) => ({ id, title: id, updatedAt, cwd: '', ...extra });

test('priorityOf: unknown/normal entries', () => {
  assert.equal(priorityOf('x', {}), 'normal');
  assert.equal(priorityOf('x', { x: { level: 'high' } }), 'high');
  assert.equal(priorityOf('x', { x: { level: 'weird' } }), 'normal');
  assert.equal(priorityOf('x', { x: null }), 'normal');
  // обратносовместимость со старым форматом {priority: number}
  assert.equal(priorityOf('x', { x: { priority: 2 } }), 'pinned');
  assert.equal(priorityOf('x', { x: { priority: 1 } }), 'high');
  assert.equal(priorityOf('x', { x: { priority: 0 } }), 'normal');
});

test('dateBucketOf: границы дней и недели', () => {
  assert.equal(dateBucketOf(NOW, NOW, B), 'today');
  assert.equal(dateBucketOf(B.todayStart, NOW, B), 'today');
  assert.equal(dateBucketOf(B.todayStart - 1, NOW, B), 'yesterday');
  assert.equal(dateBucketOf(B.yesterdayStart, NOW, B), 'yesterday');
  assert.equal(dateBucketOf(B.weekStart, NOW, B), 'week');
  assert.equal(dateBucketOf(B.weekStart - 1, NOW, B), 'earlier');
  assert.equal(dateBucketOf(undefined, NOW, B), 'earlier');
  assert.equal(dateBucketOf('junk', NOW, B), 'earlier');
});

test('buildPriorityGroups: приоритет → дата → свежесть', () => {
  const priorities = {
    'pin-old': { level: 'pinned' },
    'pin-now': { level: 'pinned' },
    'high-yes': { level: 'high' },
  };
  const sessions = [
    sess('norm-old', ago(10)),
    sess('pin-old', ago(20)), // pinned, раньше
    sess('norm-now', NOW),
    sess('high-yes', ago(1, 3600_000)), // вчера, high
    sess('pin-now', NOW - 1000),
  ];
  const groups = buildPriorityGroups(sessions, priorities, NOW);
  const keys = groups.map((g) => g.key);
  assert.ok(keys[0].startsWith('pinned:'), 'pinned первым');
  assert.ok(keys.includes('pinned:today') && keys.includes('pinned:earlier'));
  assert.ok(keys.findIndex((k) => k.startsWith('high:')) < keys.findIndex((k) => k.startsWith('normal:')));
  // pinned:today содержит pin-now; порядок внутри — по убыванию updatedAt
  const pinnedToday = groups.find((g) => g.key === 'pinned:today');
  assert.deepEqual(pinnedToday.sessions.map((s) => s.id), ['pin-now']);
  const normalToday = groups.find((g) => g.key === 'normal:today');
  assert.equal(normalToday.sessions[0].id, 'norm-now');
  // more-newest-first внутри week-группы
  const normalEarlier = groups.find((g) => g.key === 'normal:earlier');
  assert.equal(normalEarlier.sessions[0].id, 'norm-old');
});

test('buildPriorityGroups: пустой список и пустые группы', () => {
  assert.deepEqual(buildPriorityGroups([], {}, NOW), []);
  // все normal сегодня → одна группа
  const groups = buildPriorityGroups([sess('a', NOW)], {}, NOW);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, 'normal:today');
  assert.equal(groups[0].label, 'Сегодня');
});

test('sliceTempRoot: определяет temp-cwd', () => {
  assert.ok(sliceTempRoot('C:\\Users\\x\\AppData\\Local\\Temp\\dsh-temp-chats\\abc'));
  assert.ok(sliceTempRoot('/tmp/dsh-temp-chats/abc'));
  assert.ok(!sliceTempRoot('C:\\Users\\x\\Desktop\\Код'));
  assert.ok(!sliceTempRoot(''));
  assert.ok(!sliceTempRoot(undefined));
});

test('PRIORITY_LEVELS: уровни корректны', () => {
  assert.equal(PRIORITY_LEVELS.pinned, 2);
  assert.equal(PRIORITY_LEVELS.high, 1);
  assert.equal(PRIORITY_LEVELS.normal, 0);
});
