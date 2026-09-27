import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { apply } from '../lib/index.js';
import {
  buildPriorityGroups,
  dayBounds,
  dateBucketOf,
  emptyPriorityListMessage,
  filterVisibleSessions,
  finishTempRootDraftSave,
  isTempCwd,
  mutateAndConfirm,
  pruneSessionMetadata,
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
  for (const level of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    assert.equal(priorityOf('x', { x: { level } }), 'normal', `prototype key ${level} is not a priority`);
  }
  for (const sessionId of ['constructor', 'toString', '__proto__']) {
    assert.equal(priorityOf(sessionId, {}), 'normal', `inherited session key ${sessionId} is ignored`);
  }
});

test('filterVisibleSessions excludes subagents but keeps ordinary fork sessions with parentId', () => {
  const parent = sess('parent', NOW);
  const fork = sess('fork', NOW - 1, { parentId: 'parent' });
  const subagent = sess('subagent', NOW - 1, { parentId: 'parent', origin: 'subagent' });
  const archived = sess('archived', NOW - 2);
  const blank = sess('blank', NOW - 3, { blank: true });
  assert.deepEqual(
    filterVisibleSessions([parent, fork, subagent, archived, blank], ['archived'], 'parent'),
    [parent, fork],
  );
});

test('emptyPriorityListMessage distinguishes pending snapshots from a real empty list', () => {
  assert.match(emptyPriorityListMessage('pending', ''), /ещё не загружен/);
  assert.match(emptyPriorityListMessage('pending', 'missing'), /обновите страницу/);
  assert.equal(emptyPriorityListMessage('ready', ''), 'Нет чатов для отображения.');
  assert.equal(emptyPriorityListMessage('ready', '  missing  '), 'Ничего не найдено по фильтру «missing».');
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

test('dayBounds использует календарные дни при переходе DST', () => {
  const code = `
    import { dayBounds } from ${JSON.stringify(new URL('../src/purity.js', import.meta.url).href)};
    const now = new Date(2026, 2, 9, 12, 0, 0).getTime();
    const bounds = dayBounds(now);
    console.log(JSON.stringify({
      todayStart: bounds.todayStart,
      yesterdayStart: bounds.yesterdayStart,
      today: new Date(bounds.todayStart).toString(),
      yesterday: new Date(bounds.yesterdayStart).toString(),
    }));
  `;
  const bounds = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
    env: { ...process.env, TZ: 'America/New_York' },
  }));
  assert.match(bounds.today, /Mon Mar 09 2026 00:00:00/);
  assert.match(bounds.yesterday, /Sun Mar 08 2026 00:00:00/);
  assert.equal(bounds.todayStart - bounds.yesterdayStart, 23 * 60 * 60 * 1000);
});

test('server apply пересчитывает resolvedTempRoot после mutate, не сохраняя его в user section', () => {
  const service = createSettingsSectionHarness();
  const ctx = {
    logger: { warn() {}, error() {} },
    inject(dependencies, callback) {
      if (dependencies.includes('settings')) callback({ settings: service });
    },
  };

  apply(ctx, { tempChat: { tempRoot: 'D:\\initial' } });
  assert.equal(service.getSnapshot().value.tempChat.resolvedTempRoot, resolveTempRoot('D:\\initial'));

  service.mutate([{ op: 'set', path: ['tempChat', 'tempRoot'], value: 'E:\\next' }]);

  const snapshot = service.getSnapshot();
  assert.equal(snapshot.value.tempChat.tempRoot, 'E:\\next');
  assert.equal(snapshot.value.tempChat.resolvedTempRoot, resolveTempRoot('E:\\next'));
  assert.deepEqual(service.getUserSection(), { tempChat: { tempRoot: 'E:\\next' } });
});

test('mutateAndConfirm distinguishes a committed value from a resolved conflict', async () => {
  let snapshot = {
    status: 'ready',
    revision: 3,
    value: { tempChat: { tempRoot: 'D:\\old' } },
  };
  const settings = {
    getSnapshot: () => snapshot,
    async mutate(_ops, revision) {
      assert.equal(revision, 3);
      // SettingsScopeController resolves after recovery even on response.ok=false.
      snapshot = {
        status: 'ready',
        revision: 4,
        value: { tempChat: { tempRoot: 'C:\\from-another-tab' } },
      };
    },
  };
  const result = await mutateAndConfirm(
    settings,
    [{ op: 'set', path: ['tempChat', 'tempRoot'], value: 'D:\\draft' }],
    { status: 'ready', revision: 3 },
    ['tempChat', 'tempRoot'],
    'D:\\draft',
    { guard: { path: ['tempChat', 'tempRoot'], value: 'D:\\old' } },
  );
  assert.equal(result.ok, false);
  assert.equal(result.conflict, true);
  assert.equal(result.snapshot.value.tempChat.tempRoot, 'C:\\from-another-tab');

  settings.mutate = async () => {
    // An accepted no-op can retain its revision; value confirmation still wins.
    snapshot = {
      status: 'ready',
      revision: 4,
      value: { tempChat: { tempRoot: 'D:\\draft' } },
    };
  };
  const accepted = await mutateAndConfirm(
    settings,
    [{ op: 'set', path: ['tempChat', 'tempRoot'], value: 'D:\\draft' }],
    { status: 'ready', revision: 4 },
    ['tempChat', 'tempRoot'],
    'D:\\draft',
  );
  assert.equal(accepted.ok, true);
  assert.equal(accepted.conflict, false);
});

test('mutateAndConfirm serializes tempRoot and warnOnCreate writes on the latest revision', async () => {
  let snapshot = {
    status: 'ready', revision: 1,
    value: { tempChat: { tempRoot: '', warnOnCreate: true } },
  };
  const revisions = [];
  const settings = {
    getSnapshot: () => snapshot,
    async mutate(ops, revision) {
      revisions.push(revision);
      assert.equal(revision, snapshot.revision);
      await new Promise((resolve) => setTimeout(resolve, 2));
      const value = structuredClone(snapshot.value);
      for (const op of ops) {
        assert.equal(op.op, 'set');
        value.tempChat[op.path[1]] = op.value;
      }
      snapshot = { status: 'ready', revision: snapshot.revision + 1, value };
    },
  };
  const renderedSnapshot = snapshot;
  const [rootResult, warningResult] = await Promise.all([
    mutateAndConfirm(settings, [{ op: 'set', path: ['tempChat', 'tempRoot'], value: '/tmp/chats' }], renderedSnapshot, ['tempChat', 'tempRoot'], '/tmp/chats', { guard: { path: ['tempChat', 'tempRoot'], value: '' } }),
    mutateAndConfirm(settings, [{ op: 'set', path: ['tempChat', 'warnOnCreate'], value: false }], renderedSnapshot, ['tempChat', 'warnOnCreate'], false),
  ]);
  assert.equal(rootResult.ok, true);
  assert.equal(warningResult.ok, true);
  assert.deepEqual(revisions, [1, 2]);
  assert.deepEqual(snapshot.value.tempChat, { tempRoot: '/tmp/chats', warnOnCreate: false });
});

test('tempRoot draft conflict uses real settings snapshots and ignores warning-only revisions', async () => {
  const service = createSettingsSectionHarness();
  const ctx = {
    logger: { warn() {}, error() {} },
    inject(dependencies, callback) {
      if (dependencies.includes('settings')) callback({ settings: service });
    },
  };
  apply(ctx, { tempChat: { tempRoot: '/tmp/root-a' } });
  const settings = { getSnapshot: service.getSnapshot, mutate: service.mutate };

  const staleDraftSnapshot = service.getSnapshot();
  assert.equal(staleDraftSnapshot.status, 'ready');
  assert.equal(staleDraftSnapshot.value.tempChat.tempRoot, '/tmp/root-a');
  service.mutate([{ op: 'set', path: ['tempChat', 'tempRoot'], value: '/tmp/root-b' }]);
  const conflict = await mutateAndConfirm(
    settings,
    [{ op: 'set', path: ['tempChat', 'tempRoot'], value: '/tmp/root-from-draft' }],
    staleDraftSnapshot,
    ['tempChat', 'tempRoot'],
    '/tmp/root-from-draft',
    { guard: { path: ['tempChat', 'tempRoot'], value: staleDraftSnapshot.value.tempChat.tempRoot } },
  );
  assert.equal(conflict.ok, false);
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.snapshot.value.tempChat.tempRoot, '/tmp/root-b');
  assert.equal(service.getSnapshot().value.tempChat.tempRoot, '/tmp/root-b', 'stale draft must not overwrite the rival root');

  const current = service.getSnapshot();
  service.mutate([{ op: 'set', path: ['tempChat', 'warnOnCreate'], value: false }]);
  const warningOnlyChange = await mutateAndConfirm(
    settings,
    [{ op: 'set', path: ['tempChat', 'tempRoot'], value: '/tmp/root-c' }],
    current,
    ['tempChat', 'tempRoot'],
    '/tmp/root-c',
    { guard: { path: ['tempChat', 'tempRoot'], value: current.value.tempChat.tempRoot } },
  );
  assert.equal(warningOnlyChange.ok, true);
  assert.equal(warningOnlyChange.conflict, false);
  assert.equal(warningOnlyChange.snapshot.value.tempChat.tempRoot, '/tmp/root-c');
  assert.equal(warningOnlyChange.snapshot.value.tempChat.warnOnCreate, false);
});

test('tempRoot save preserves a newer draft typed while the request is pending', () => {
  const result = finishTempRootDraftSave(4, 5, '/tmp/root-b', '/tmp/root-a');
  assert.deepEqual(result, { draft: '/tmp/root-b', baseRoot: '/tmp/root-a' });
  assert.deepEqual(finishTempRootDraftSave(4, 4, '/tmp/root-a', '/tmp/root-a'), {
    draft: undefined,
    baseRoot: undefined,
  });
});

test('pending session snapshots do not prune priority or temp metadata before first ready list', () => {
  const now = 1_800_000_000_000;
  const state = {
    tempMarks: {
      oldAlive: { tempPath: '/tmp/old-alive', createdAt: now - 40 * 86400000 },
      oldUnknown: { tempPath: '/tmp/old-unknown', createdAt: now - 40 * 86400000 },
    },
    priorities: {
      oldAlive: { level: 'high', updatedAt: now - 40 * 86400000 },
      oldUnknown: { level: 'pinned', updatedAt: now - 40 * 86400000 },
    },
  };
  assert.equal(pruneSessionMetadata(state, { phase: 'pending', byId: {} }, now), undefined);

  const changes = pruneSessionMetadata(state, { phase: 'ready', byId: { oldAlive: {} } }, now);
  assert.deepEqual(Object.keys(changes).sort(), ['priorities', 'tempMarks']);
  assert.deepEqual(Object.keys(changes.tempMarks), ['oldAlive']);
  assert.deepEqual(Object.keys(changes.priorities), ['oldAlive']);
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
  assert.ok(isTempCwd('C:\\DSH-TEMP-CHATS\\abc')); // Windows без server root — case-insensitive
  assert.ok(!isTempCwd('/DSH-TEMP-CHATS/abc', undefined, 'linux')); // POSIX сохраняет регистр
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
  assert.ok(!isTempCwd('/home/me/Projects/dsh-temp-chats/project', '/tmp/dsh-temp-chats', 'linux'));
  assert.ok(isTempCwd('/tmp/dsh-temp-chats/project', '/tmp/dsh-temp-chats', 'linux'));
  assert.ok(isTempCwd('/tmp/chats\\with-backslash/project', '/tmp/chats\\with-backslash', 'linux'));
  assert.ok(!isTempCwd('/tmp/chats/with-backslash/project', '/tmp/chats\\with-backslash', 'linux'));
  assert.ok(isTempCwd('c:/USERS/x/TEMP/ABC', 'C:\\Users\\x\\Temp', 'win32'));
  assert.ok(isTempCwd('\\\\SERVER\\share\\Temp\\abc', '//server/share/TEMP', 'win32'));
  assert.ok(isTempCwd('\\\\SERVER\\share', '//server/share/', 'win32'));
  assert.ok(!isTempCwd('D:\\scratch\\chat', 'C:\\scratch', 'win32'));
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
  assert.equal(resolveTempRoot('D:\\scratch'), process.platform === 'win32' ? 'D:\\scratch' : fallback);
  assert.equal(resolveTempRoot('/var/tmp/x'), path.resolve('/var/tmp/x'));
  assert.equal(resolveTempRoot('D:\\scratch', 'linux'), fallback, 'Windows absolute is invalid on POSIX');
  assert.equal(resolveTempRoot('/var/tmp/x', 'linux'), '/var/tmp/x', 'POSIX absolute remains valid on POSIX');
});

test('PRIORITY_LEVELS: уровни корректны', () => {
  assert.equal(PRIORITY_LEVELS.pinned, 2);
  assert.equal(PRIORITY_LEVELS.high, 1);
  assert.equal(PRIORITY_LEVELS.normal, 0);
});

function createSettingsSectionHarness() {
  let hooks;
  let base;
  let user = {};
  let snapshot;
  let schema;
  let revision = 0;
  const resolve = () => {
    snapshot = schema(mergeLayers(base, user));
    hooks.validate?.(snapshot);
  };
  return {
    installSection(_owner, _namespace, nextSchema, entry, sectionHooks) {
      hooks = sectionHooks;
      schema = nextSchema;
      base = entry;
      resolve();
      hooks.setSource(() => snapshot);
      hooks.onChange();
    },
    mutate(ops, expectedRevision) {
      if (expectedRevision !== undefined && expectedRevision !== revision) return false;
      for (const op of ops) {
        assert.equal(op.op, 'set');
        let current = user;
        for (const part of op.path.slice(0, -1)) {
          current[part] ??= {};
          current = current[part];
        }
        current[op.path.at(-1)] = op.value;
      }
      resolve();
      revision += 1;
      hooks.onChange();
      return true;
    },
    getSnapshot() {
      return { status: 'ready', value: structuredClone(snapshot), revision, writable: true };
    },
    getUserSection() {
      return structuredClone(user);
    },
  };
}

function mergeLayers(under, over) {
  if (over === undefined) return under;
  if (!isPlainObject(under) || !isPlainObject(over)) return over;
  const merged = { ...under };
  for (const [key, value] of Object.entries(over)) {
    merged[key] = key in merged ? mergeLayers(merged[key], value) : value;
  }
  return merged;
}

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
