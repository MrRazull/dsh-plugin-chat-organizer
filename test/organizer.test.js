import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildPriorityGroups,
  dayBounds,
  dateBucketOf,
  isTempCwd,
  priorityOf,
  validAbsoluteTempRoot,
  PRIORITY_LEVELS,
} from '../src/purity.js';
import { resolveTempRoot, name, SETTINGS_NAMESPACE } from '../lib/index.js';

const NOW = new Date('2026-09-25T15:00:00').getTime();
const B = dayBounds(NOW);
const ago = (days, hourOffset = 0) => B.todayStart - days * 86400000 + hourOffset;

const sess = (id, updatedAt, extra = {}) => ({ id, title: id, updatedAt, cwd: '', ...extra });

test('метаданные плагина', () => {
  assert.equal(name, 'dsh-plugin-chat-organizer');
  assert.equal(SETTINGS_NAMESPACE, 'dsh-chat-organizer');
});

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
  const pinnedToday = groups.find((g) => g.key === 'pinned:today');
  assert.deepEqual(pinnedToday.sessions.map((s) => s.id), ['pin-now']);
  const normalToday = groups.find((g) => g.key === 'normal:today');
  assert.equal(normalToday.sessions[0].id, 'norm-now');
  const normalEarlier = groups.find((g) => g.key === 'normal:earlier');
  assert.equal(normalEarlier.sessions[0].id, 'norm-old');
});

test('buildPriorityGroups: пустой список, метки, флаги строк', () => {
  assert.deepEqual(buildPriorityGroups([], {}, NOW), []);
  const groups = buildPriorityGroups(
    [{ id: 'a', updatedAt: NOW, cwd: '', displayTitle: 'Заголовок', isTemp: true, running: true, blank: true }],
    {},
    NOW,
  );
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, 'normal:today');
  assert.equal(groups[0].label, 'Сегодня');
  const row = groups[0].sessions[0];
  assert.equal(row.title, 'Заголовок'); // title ← displayTitle при отсутствии title
  assert.ok(row.isTemp && row.running && row.blank);
  // priority-метка в label для high
  const high = buildPriorityGroups([sess('h', NOW)], { h: { level: 'high' } }, NOW);
  assert.equal(high[0].label, 'Сегодня · High');
  assert.equal(high[0].sessions[0].priority, 'high');
});

test('buildPriorityGroups: сортировка внутри группы по updatedAt desc, затем id', () => {
  const groups = buildPriorityGroups(
    [sess('b', NOW), sess('a', NOW), sess('c', NOW - 5000)],
    {},
    NOW,
  );
  assert.deepEqual(groups[0].sessions.map((s) => s.id), ['a', 'b', 'c']);
});

test('isTempCwd: дефолтный и кастомный корни', () => {
  // дефолтный корень
  assert.ok(isTempCwd('C:\\Users\\x\\AppData\\Local\\Temp\\dsh-temp-chats\\abc'));
  assert.ok(isTempCwd('/tmp/dsh-temp-chats/abc'));
  assert.ok(isTempCwd('/tmp/dsh-temp-chats/'));
  assert.ok(isTempCwd('/DSH-TEMP-CHATS/abc')); // регистронезависимо
  // кастомный корень — только если передан
  assert.ok(!isTempCwd('D:\\scratch\\chat1'));
  assert.ok(isTempCwd('D:\\scratch\\chat1', 'D:\\scratch'));
  assert.ok(isTempCwd('D:/scratch/chat1', 'D:\\scratch\\'));
  assert.ok(isTempCwd('D:\\scratch', 'D:\\scratch')); // сам корень
  // чужие пути
  assert.ok(!isTempCwd('C:\\Users\\x\\Desktop\\Код', 'D:\\scratch'));
  assert.ok(!isTempCwd('D:\\scratch-other\\chat', 'D:\\scratch')); // префикс не по границе сегмента
  assert.ok(!isTempCwd(''));
  assert.ok(!isTempCwd(undefined));
});

test('validAbsoluteTempRoot: только абсолютный путь без %', () => {
  const fallback = '/fallback';
  assert.equal(validAbsoluteTempRoot('D:\\scratch', fallback), 'D:\\scratch');
  assert.equal(validAbsoluteTempRoot('/var/tmp/x', fallback), '/var/tmp/x');
  assert.equal(validAbsoluteTempRoot('  /var/tmp/x  ', fallback), '/var/tmp/x');
  assert.equal(validAbsoluteTempRoot('%TEMP%\\x', fallback), fallback);
  assert.equal(validAbsoluteTempRoot('relative/path', fallback), fallback);
  assert.equal(validAbsoluteTempRoot('', fallback), fallback);
  assert.equal(validAbsoluteTempRoot('   ', fallback), fallback);
  assert.equal(validAbsoluteTempRoot(undefined, fallback), fallback);
});

test('resolveTempRoot: серверный резолв', () => {
  const fallback = path.join(tmpdir(), 'dsh-temp-chats');
  assert.equal(resolveTempRoot(''), fallback);
  assert.equal(resolveTempRoot('   '), fallback);
  assert.equal(resolveTempRoot(undefined), fallback);
  assert.equal(resolveTempRoot('%TEMP%\\chats'), fallback);
  assert.equal(resolveTempRoot('relative/path'), fallback);
  assert.equal(resolveTempRoot('D:\\scratch'), 'D:\\scratch');
  assert.equal(resolveTempRoot('/var/tmp/x'), path.resolve('/var/tmp/x'));
});

test('PRIORITY_LEVELS: уровни корректны', () => {
  assert.equal(PRIORITY_LEVELS.pinned, 2);
  assert.equal(PRIORITY_LEVELS.high, 1);
  assert.equal(PRIORITY_LEVELS.normal, 0);
});
