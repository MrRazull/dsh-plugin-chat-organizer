// Тесты edge-веток purity.js, контракты конфиг-логики, клиентские сторы
// (volatile/persisted) и syncFromSettings. Постоянная часть suite
// (подахватывается через test/*.test.js).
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
} from '../src/purity.js';
import { resolveTempRoot } from '../lib/index.js';

const NOW = new Date('2026-09-25T15:00:00').getTime();
const B = dayBounds(NOW);
const ago = (days) => B.todayStart - days * 86400000;
const sess = (id, updatedAt, extra = {}) => ({ id, title: id, updatedAt, cwd: '', ...extra });

// ---------- 1. priorityOf: edge-ветки ----------

test('priorityOf: массив-вместо-объекта и нестандартные форматы', () => {
  // entry — массив: typeof 'object' проходит первый гейт, но без level/priority → normal.
  assert.equal(priorityOf('x', { x: ['pinned'] }), 'normal');
  assert.equal(priorityOf('x', { x: { level: 2 } }), 'normal'); // level — не строка
  assert.equal(priorityOf('x', { x: { level: null } }), 'normal');
  // старый формат: приоритет-число вне известных значений
  assert.equal(priorityOf('x', { x: { priority: 5 } }), 'normal');
  assert.equal(priorityOf('x', { x: { priority: -1 } }), 'normal');
  // priorities целиком — не объект
  assert.equal(priorityOf('x', null), 'normal');
  assert.equal(priorityOf('x', undefined), 'normal');
  assert.equal(priorityOf('x', []), 'normal'); //[]
  assert.equal(priorityOf('x', 'junk'), 'normal');
  // пустая строка как level
  assert.equal(priorityOf('x', { x: { level: '' } }), 'normal');
});

// ---------- 2. buildPriorityGroups: edge-ветки updatedAt и session-объектов ----------

test('buildPriorityGroups: updatedAt null/undefined/NaN/строка → earlier (?? 0)', () => {
  const sessions = [
    sess('a', null),
    sess('b', undefined),
    sess('c', NaN),
    sess('d', '2026-09-25'),
    sess('e', -100),
  ];
  const groups = buildPriorityGroups(sessions, {}, NOW);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, 'normal:earlier');
  assert.deepEqual(groups[0].sessions.map((s) => s.id).sort(), ['a', 'b', 'c', 'd', 'e']);
  // все «нулевые» значения равны — тай-брейк по id
  assert.equal(groups[0].sessions[0].updatedAt, 0);
});

test('buildPriorityGroups: session без id не роняет и не путает сортировку', () => {
  const groups = buildPriorityGroups(
    [sess(undefined, ago(1)), sess('k', NOW)],
    {},
    NOW,
  );
  assert.equal(groups.length, 2);
  assert.equal(groups[0].key, 'normal:today');
  assert.equal(groups[0].sessions[0].id, 'k');
  const yesterday = groups.find((g) => g.key === 'normal:yesterday');
  assert.equal(yesterday.sessions.length, 1);
  assert.equal(yesterday.sessions[0].id, undefined); // фиксируем: ряд с undefined id проходит насквозь
});

test('buildPriorityGroups: две сессии enable тай-брейк при равном updatedAt — стабильный порядок id', () => {
  const groups = buildPriorityGroups(
    [sess('b', NOW), sess('a', NOW)],
    {},
    NOW,
  );
  assert.deepEqual(groups[0].sessions.map((s) => s.id), ['a', 'b']);
});

// ---------- 3. dateBucketOf: Infinity / отрицательные ----------

test('dateBucketOf: Infinity и отрицательные числа → earlier', () => {
  assert.equal(dateBucketOf(Infinity, NOW, B), 'earlier');
  assert.equal(dateBucketOf(-1, NOW, B), 'earlier');
});

// ---------- 4. isTempCwd: edge-ветки ----------

test('isTempCwd: fallback без resolved root распознаёт сегмент dsh-temp-chats', () => {
  // До загрузки Settings абсолютный server root неизвестен, поэтому остаётся
  // запасная проверка имени папки, включая путь из одного сегмента.
  assert.equal(isTempCwd('dsh-temp-chats'), true);
});

test('isTempCwd: сегмент с префиксом my-dsh-temp-chats — НЕ temp', () => {
  assert.equal(isTempCwd('/x/my-dsh-temp-chats/y'), false);
  assert.equal(isTempCwd('C:\\x\\my-dsh-temp-chats\\y'), false);
  assert.equal(isTempCwd('/tmp/dsh-temp-chats-x/y'), false); // суффикс-сегмент тоже нет
  // точные границы всё ещё работают
  assert.equal(isTempCwd('/tmp/dsh-temp-chats'), true);
  assert.equal(isTempCwd('/tmp/foo/dsh-temp-chats/y'), true);
});

test('isTempCwd: resolvedRoot-нормализация', () => {
  // корень из пробелов == отсутствие корня
  assert.equal(isTempCwd('D:\\scratch\\a', '   '), false);
  // корень оставляет регистронезависимость и хвостовые слэши
  assert.equal(isTempCwd('d:\\SCRATCH\\a', 'D:\\Scratch\\'), true);
  // resolvedRoot — не строка (число) — игнорируется
  assert.equal(isTempCwd('D:\\scratch\\a', 42), false);
  // cwd из пробелов — валидная непустая строка, но не temp
  assert.equal(isTempCwd('  '), false);
});

// ---------- 5. validAbsoluteTempRoot: UNC, backslash-relative, C: ----------

test('validAbsoluteTempRoot: UNC и граничные Windows-пути', () => {
  const fb = '/fallback';
  // UNC-путь \\server\share — startsWith('\\') → принимается
  assert.equal(validAbsoluteTempRoot('\\\\server\\share', fb), '\\\\server\\share');
  // '\rel' — начинается с обратного слэша → принимается как «абсолютный»,
  // хотя это не абсолютный путь в Windows-смысле (фиксируем поведение, см. отчёт)
  assert.equal(validAbsoluteTempRoot('\\rel', fb), '\\rel');
  // 'C:' без слэша — не принимается → fallback
  assert.equal(validAbsoluteTempRoot('C:', fb), fb);
  // 'C:\\' — принимается
  assert.equal(validAbsoluteTempRoot('C:\\', fb), 'C:\\');
  // число вместо строки
  assert.equal(validAbsoluteTempRoot(0, fb), fb);
});

test('resolveTempRoot validates absolute paths for the server OS', () => {
  const fb = '/fallback';
  const serverFb = path.join(tmpdir(), 'dsh-temp-chats');
  assert.equal(resolveTempRoot('D:\\scratch') === serverFb, process.platform !== 'win32');
  assert.notEqual(resolveTempRoot('/var/tmp/x'), serverFb);
  for (const c of ['%TEMP%\\x', 'relative/path', 'C:']) assert.equal(resolveTempRoot(c), serverFb);
  // The UI helper recognizes path syntax; the server still applies its own OS rules.
  assert.equal(validAbsoluteTempRoot('D:\\scratch', fb), 'D:\\scratch');
});

// ---------- 6. resolveTempRoot: ещё ветки ----------

test('resolveTempRoot: UNC и backslash-only', () => {
  // Rooted Windows-only values are rejected on POSIX and resolved on Windows.
  const resolved = resolveTempRoot('\\rel');
  assert.ok(path.isAbsolute(resolved));
  assert.equal(resolveTempRoot('C:'), path.join(tmpdir(), 'dsh-temp-chats')); // буква без слэша — fallback
  assert.equal(resolveTempRoot(123), path.join(tmpdir(), 'dsh-temp-chats')); // не строка
});

// ---------- 7. Клиентские сторы: volatile не пишет localStorage ----------

const LOCAL_STATE_KEY = 'dsh-plugin-chat-organizer.state.v1';
let clientImportId = 0;

function makeMemoryStorage(initialState) {
  const map = new Map();
  if (initialState !== undefined) {
    map.set(LOCAL_STATE_KEY, typeof initialState === 'string' ? initialState : JSON.stringify(initialState));
  }
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _dump: () => { const raw = map.get(LOCAL_STATE_KEY); return raw ? JSON.parse(raw) : null; },
  };
}

async function loadClient(storage) {
  globalThis.window = { localStorage: storage };
  const moduleUrl = new URL('../src/client.js', import.meta.url);
  moduleUrl.searchParams.set('test-import', String(++clientImportId));
  return import(moduleUrl.href);
}

test('client: malformed nested records from initial localStorage are discarded safely', async () => {
  const priorities = {
    valid: { level: 'pinned', priority: 2, updatedAt: 123 },
    nullRecord: null,
    primitiveRecord: 4,
    arrayRecord: [{ level: 'high' }],
    badLevel: { level: 'constructor', priority: 2, updatedAt: 123 },
    badLegacyPriority: { priority: 9, updatedAt: 123 },
  };
  Object.defineProperty(priorities, '__proto__', {
    enumerable: true,
    value: { level: 'high', priority: 1, updatedAt: 123 },
  });
  const tempMarks = {
    valid: { tempPath: '/tmp/valid', createdAt: Date.now() },
    nullRecord: null,
    primitiveRecord: 'bad',
    invalidTimestamp: { tempPath: '/tmp/bad', createdAt: 'yesterday' },
    missingPath: { createdAt: Date.now() },
  };
  Object.defineProperty(tempMarks, '__proto__', {
    enumerable: true,
    value: { tempPath: '/tmp/bad', createdAt: 'not-a-time' },
  });
  const storage = makeMemoryStorage({ priorities, tempMarks, priorityOrder: true });
  const client = await loadClient(storage);

  // The first state mutation writes the state loaded above back to actual
  // localStorage, so this checks sanitization during module initialization.
  client.setPriority('new', 'high');
  const stored = storage._dump();
  assert.deepEqual(Object.keys(stored.priorities).sort(), ['__proto__', 'new', 'valid']);
  assert.deepEqual(Object.keys(stored.tempMarks), ['valid']);
  assert.equal(stored.priorities.valid.level, 'pinned');
  assert.equal(stored.priorities.__proto__.level, 'high');
  assert.equal(stored.tempMarks.valid.tempPath, '/tmp/valid');
});

test('client: createTempChat без настроек честно отказывает (root не загружен)', async () => {
  const storage = makeMemoryStorage();
  const client = await loadClient(storage);
  const called = [];
  const id = await client.createTempChat({ create: async (o) => { called.push(o); return 'x'; }, open: async () => {} });
  assert.equal(id, undefined); // settings не пришли → не создаём
  assert.equal(called.length, 0, 'sessions.create не должен зваться без resolvedRoot');
});

// Хелпер: клиент с синхронизированными серверными настройками.
async function makeReadyClient(storage, overrides = {}) {
  const client = await loadClient(storage);
  const settings = {
    getSnapshot: () => ({ status: 'ready', value: {
      tempChat: { enabled: true, tempRoot: '', warnOnCreate: true, resolvedTempRoot: 'D:\\resolved-root', ...overrides.tempChat },
      sorting: { enabled: true, ...overrides.sorting },
    } }),
    subscribe: () => () => {},
  };
  const fakeCtx = {
    inject: (names, fn) => fn({
      settingsScope: { bind: () => settings },
      slots: { inject: () => () => {} },
      sessions: {},
      workspaces: {},
      commandUi: { register: () => {} },
      effect: () => () => {},
    }),
    logger: { warn: () => {}, error: () => {} },
  };
  client.apply(fakeCtx);
  return client;
}

test('client: volatile-стор (status) не пишет в localStorage, persist-метки пишутся', async () => {
  const storage = makeMemoryStorage();
  const client = await makeReadyClient(storage);
  const created = [];
  const id = await client.createTempChat({ create: async ({ cwd }) => { created.push(cwd); return 's-temp-1'; }, open: async () => {} });
  assert.equal(id, 's-temp-1');
  assert.ok(created[0].startsWith('D:\\resolved-root/'), `cwd из resolvedTempRoot: ${created[0]}`);
  // persist-стор записался и содержит temp-метку…
  const dump = storage._dump();
  assert.ok(dump, 'persisted-стор должен был записаться');
  assert.ok(dump.tempMarks['s-temp-1'], 'temp-метка должна попасть в localStorage');
  assert.equal('tempRootResolved' in dump, false, 'серверный resolvedTempRoot остаётся volatile');
  assert.equal('warnOnCreate' in dump, false, 'серверная настройка предупреждения не дублируется в localStorage');
  // …а volatile-поля (text/at статуса) — нет
  assert.ok(!('text' in dump), 'volatile-состояние (status text) НЕ должно попадать в localStorage');
  assert.ok(!('at' in dump), 'volatile-состояние (status at) НЕ должно попадать в localStorage');
});

test('client: settings subscription обновляет root для новых чатов и не персистит серверные поля', async () => {
  const storage = makeMemoryStorage();
  const client = await loadClient(storage);
  const listeners = [];
  let snapshot = { status: 'ready', value: {
    tempChat: { enabled: true, tempRoot: 'D:\\first', warnOnCreate: false, resolvedTempRoot: 'D:\\first' },
    sorting: { enabled: true },
  }, revision: 1, writable: true };
  const settings = {
    getSnapshot: () => snapshot,
    subscribe: (fn) => { listeners.push(fn); return () => {}; },
  };
  const fakeCtx = {
    inject: (names, fn) => fn({
      settingsScope: { bind: () => settings },
      slots: { inject: () => () => {} },
      sessions: {},
      workspaces: {},
      commandUi: { register: () => {} },
      effect: () => () => {},
    }),
    logger: { warn: () => {}, error: () => {} },
  };
  client.apply(fakeCtx);
  const createdBeforeChange = [];
  const firstId = await client.createTempChat({ create: async ({ cwd }) => { createdBeforeChange.push(cwd); return 's-first'; }, open: async () => {} });
  assert.equal(firstId, 's-first');
  assert.ok(createdBeforeChange[0].startsWith('D:\\first/'), `cwd из первого серверного snapshot: ${createdBeforeChange[0]}`);

  snapshot = { status: 'ready', value: {
    tempChat: { enabled: true, tempRoot: 'E:\\second', warnOnCreate: true, resolvedTempRoot: 'E:\\second' },
    sorting: { enabled: true },
  }, revision: 2, writable: true };
  listeners.forEach((listener) => listener());
  const createdAfterChange = [];
  const id = await client.createTempChat({ create: async ({ cwd }) => { createdAfterChange.push(cwd); return 's2'; }, open: async () => {} });
  assert.equal(id, 's2');
  assert.ok(createdAfterChange[0].startsWith('E:\\second/'), `новый cwd из обновлённого server snapshot: ${createdAfterChange[0]}`);
  const dump = storage._dump();
  assert.equal('tempRootResolved' in dump, false);
  assert.equal('warnOnCreate' in dump, false);
});

test('client: preserves POSIX backslashes in server-resolved temp roots', async () => {
  const storage = makeMemoryStorage();
  const client = await makeReadyClient(storage, {
    tempChat: { resolvedTempRoot: '/tmp/chats\\with-backslash/' },
  });
  const created = [];
  const id = await client.createTempChat({
    create: async ({ cwd }) => { created.push(cwd); return 'posix-path'; },
    open: async () => {},
  });
  assert.equal(id, 'posix-path');
  assert.ok(created[0].startsWith('/tmp/chats\\with-backslash/'), `backslash remains a filename character: ${created[0]}`);
});

test('client: ignores stale local server gates while settings are unavailable', async () => {
  const storage = makeMemoryStorage({
    priorityOrder: true,
    tempEnabled: false,
    sortingEnabled: false,
  });
  const client = await loadClient(storage);
  const registrations = new Map();
  const commands = new Map();
  const settings = {
    getSnapshot: () => ({ status: 'unavailable' }),
    subscribe: () => () => {},
  };
  const scope = {
    settingsScope: { bind: () => settings },
    slots: {
      inject: (_name, register) => register(),
      register: (options, render) => {
        registrations.set(options.id, { options, render });
        return () => registrations.delete(options.id);
      },
    },
    sessions: {},
    workspaces: {},
    commandUi: {
      register: (options) => {
        commands.set(options.name, options);
        return () => commands.delete(options.name);
      },
    },
    effect: (run) => run(),
  };
  client.apply({ inject: (_names, register) => register(scope) });

  assert.equal(commands.get('temp').available(), true, 'stale tempEnabled=false must not gate the command');
  assert.equal(registrations.has('chat-organizer-browser'), true, 'stale sortingEnabled=false must not gate sorting');

  client.setPriority('s1', 'high');
  const stored = storage._dump();
  assert.equal('tempEnabled' in stored, false);
  assert.equal('sortingEnabled' in stored, false);
});

test('client: priority rows are native buttons with keyboard context menus', async () => {
  const client = await loadClient(makeMemoryStorage());
  const opened = [];
  const menus = [];
  const element = client.SessionRow({
    row: { id: 'fork-1', title: 'Forked chat' },
    current: 'fork-1',
    onOpen: (id) => opened.push(id),
    onMenu: (event, row) => menus.push({ event, row }),
  });

  assert.equal(element.type, 'button');
  assert.equal(element.props.type, 'button');
  assert.equal(element.props.role, undefined, 'buttons use native list semantics instead of claiming a treeitem role');
  assert.equal(element.props['aria-current'], 'page');
  for (const key of ['Enter', ' ']) {
    let prevented = false;
    element.props.onKeyDown({ key, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, false, 'native button activation is left to the browser');
  }
  assert.deepEqual(opened, []);
  element.props.onClick();
  assert.deepEqual(opened, ['fork-1']);

  let prevented = false;
  let stopped = false;
  const keyEvent = {
    key: 'F10',
    shiftKey: true,
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; },
  };
  element.props.onKeyDown(keyEvent);
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(menus[0].event, keyEvent);
  assert.equal(menus[0].row.id, 'fork-1');
});

test('client: fork id survives best-effort title rename failure', async () => {
  const client = await loadClient(makeMemoryStorage());
  const forkOptions = [];
  const opened = [];
  const renameCalls = [];
  const statuses = [];
  const sessions = {
    fork: async (options) => {
      forkOptions.push(options);
      return 'fork-1';
    },
    binding: (id) => id === 'fork-1' ? { session: {
      rename: async (title) => {
        renameCalls.push(title);
        return { ok: false, error: { message: 'rename rejected' } };
      },
    } } : undefined,
  };

  const childId = await client.forkSessionSafely(
    sessions,
    { id: 'source-1', title: 'Chat (2)' },
    async (id) => { opened.push(id); return true; },
    (message) => statuses.push(message),
  );

  assert.equal(childId, 'fork-1');
  assert.deepEqual(forkOptions, [{ sessionId: 'source-1' }], 'fork must not ask host to rename before returning its id');
  assert.deepEqual(opened, ['fork-1']);
  assert.deepEqual(renameCalls, ['Chat (3)']);
  assert.match(statuses[0], /создан и открыт, но переименование не удалось: rename rejected/);
});

test('client: priority toggle остаётся в footer, когда single-slot browser отключён', async () => {
  const storage = makeMemoryStorage();
  const client = await loadClient(storage);
  client.setPriorityOrder(false);
  const registrations = new Map();
  const snapshot = { status: 'ready', value: {
    tempChat: { enabled: true, resolvedTempRoot: '/tmp/dsh-temp-chats', warnOnCreate: true },
    sorting: { enabled: true },
  }, revision: 1, writable: true };
  const settings = { getSnapshot: () => snapshot, subscribe: () => () => {} };
  const scope = {
    settingsScope: { bind: () => settings },
    slots: {
      inject: (_name, register) => register(),
      register: (options, render) => {
        registrations.set(options.id, { options, render });
        return () => registrations.delete(options.id);
      },
    },
    sessions: {},
    workspaces: {},
    commandUi: { register: () => () => {} },
    effect: () => () => {},
  };
  client.apply({ inject: (_names, register) => register(scope) });

  assert.equal(registrations.has('chat-organizer-actions'), true);
  assert.equal(registrations.has('chat-organizer-browser'), false);
  const footer = registrations.get('chat-organizer-actions').render({ wide: false });
  assert.equal(footer.type.name, 'FooterActions');
  const footerContent = footer.type(footer.props);
  assert.equal(footerContent.props.style.flexDirection, 'column');
  assert.equal(footerContent.props.style.width, 36);
  assert.deepEqual(footerContent.props.children.map((child) => child.type.name), ['TempChatButton', 'PriorityToggle']);

  client.setPriorityOrder(true);
  assert.equal(registrations.has('chat-organizer-browser'), true);
  assert.equal(registrations.get('chat-organizer-browser').options.priority, -1);
  client.setPriorityOrder(false);
  assert.equal(registrations.has('chat-organizer-browser'), false);
  assert.equal(registrations.has('chat-organizer-actions'), true);
});

test('client: setPriority пишет persist-стор (localStorage) и удаляет normal', async () => {
  const storage = makeMemoryStorage();
  const client = await loadClient(storage);
  client.setPriority('s1', 'pinned');
  let dump = storage._dump();
  assert.equal(dump.priorities.s1.level, 'pinned');
  assert.equal(dump.priorities.s1.priority, 2);
  assert.ok(Number.isFinite(dump.priorities.s1.updatedAt));
  client.setPriority('s1', 'normal');
  dump = storage._dump();
  assert.ok(!('s1' in dump.priorities), 'normal удаляет запись');
});
