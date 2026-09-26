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

test('isTempCwd: голое имя dsh-temp-chats (без слэшей) — детектится?', () => {
  // regex (^|/)dsh-temp-chats(/|$) МАТЧИТ путь, целиком равный имени папки:
  // (^)dsh-temp-chats($) → true. Фиксируем текущее поведение: голое относительное
  // имя «dsh-temp-chats» считается temp-чатом (возможный overmatch, см. отчёт).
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

test('validAbsoluteTempRoot vs resolveTempRoot: консистентность решений', () => {
  const fb = '/fallback';
  const serverFb = path.join(tmpdir(), 'dsh-temp-chats');
  // Оба должны либо принимать, либо оба фолбечить.
  const checked = [
    'D:\\scratch', '/var/tmp/x', '%TEMP%\\x', 'relative/path', 'C:',
  ];
  for (const c of checked) {
    assert.equal(
      validAbsoluteTempRoot(c, fb) === fb,
      resolveTempRoot(c) === serverFb,
      `расхождение веток для: ${c}`,
    );
  }
  // «\\rel» — клиент приемлет сырым, сервер делает path.resolve
  // (привязка к cwd процесса). Фиксируем расхождение (см. отчёт, потенциальный баг).
  assert.equal(validAbsoluteTempRoot('\\rel', fb), '\\rel');
});

// ---------- 6. resolveTempRoot: ещё ветки ----------

test('resolveTempRoot: UNC и backslash-only', () => {
  // '\\rel' — startsWith('\\') → path.resolve → привязка к cwd процесса
  const resolved = resolveTempRoot('\\rel');
  assert.ok(path.isAbsolute(resolved));
  assert.equal(resolveTempRoot('C:'), path.join(tmpdir(), 'dsh-temp-chats')); // буква без слэша — fallback
  assert.equal(resolveTempRoot(123), path.join(tmpdir(), 'dsh-temp-chats')); // не строка
});

// ---------- 7. Серверный конфиг-контракт (симуляция setSource-геттера) ----------
// РЕПЛИКА логики apply()/lib/index.js: buildConfigSource(get, config).
// Для тестируемости предлагается рефакторинг (см. отчёт) — вынести эту чистую
// функцию из apply(). Пока проверяем реплику, идентичную lib/index.js (строки 93-106).

function buildConfigSource(get, config) {
  return () => {
    const current = (typeof get === 'function' ? get() : undefined) ?? {};
    return {
      tempChat: {
        enabled: current.tempChat?.enabled ?? config.tempChat.enabled,
        tempRoot: current.tempChat?.tempRoot ?? config.tempChat.tempRoot,
        warnOnCreate: current.tempChat?.warnOnCreate ?? config.tempChat.warnOnCreate,
        resolvedTempRoot: resolveTempRoot(current.tempChat?.tempRoot ?? config.tempChat.tempRoot),
      },
      sorting: {
        enabled: current.sorting?.enabled ?? config.sorting.enabled,
      },
    };
  };
}

const baseConfig = {
  tempChat: { enabled: true, tempRoot: '', warnOnCreate: true },
  sorting: { enabled: true },
};

test('buildConfigSource: геттер разворачивается на каждый вызов (не замерзает)', () => {
  let settingsValue = { tempChat: { enabled: false, tempRoot: 'D:\\scratch', warnOnCreate: false }, sorting: { enabled: false } };
  const source = buildConfigSource(() => settingsValue, baseConfig);
  const snap1 = source();
  assert.equal(snap1.tempChat.tempRoot, 'D:\\scratch');
  assert.equal(snap1.tempChat.resolvedTempRoot, 'D:\\scratch');
  assert.equal(snap1.tempChat.warnOnCreate, false);
  assert.equal(snap1.tempChat.enabled, false);
  // сеттингс обновился → снапшот тоже (геттер, не значение)
  settingsValue = { tempChat: { enabled: true, tempRoot: '%TEMP%\\x', warnOnCreate: true }, sorting: { enabled: true } };
  const snap2 = source();
  assert.equal(snap2.tempChat.tempRoot, '%TEMP%\\x');
  assert.equal(snap2.tempChat.resolvedTempRoot, path.join(tmpdir(), 'dsh-temp-chats')); // %-фолбэк
});

test('buildConfigSource: get() === undefined (секция сброшена) → базовые значения', () => {
  const source = buildConfigSource(() => undefined, baseConfig);
  const snap = source();
  assert.equal(snap.tempChat.enabled, true);
  assert.equal(snap.tempChat.tempRoot, '');
  assert.equal(snap.tempChat.warnOnCreate, true);
  assert.equal(snap.tempChat.resolvedTempRoot, path.join(tmpdir(), 'dsh-temp-chats'));
  assert.equal(snap.sorting.enabled, true);
});

test('buildConfigSource: get — не функция → базовые значения', () => {
  const source = buildConfigSource('junk', baseConfig);
  assert.equal(source().tempChat.enabled, true);
});

test('buildConfigSource: частичный снапшот → пофиговое слияние ?? базовых', () => {
  const source = buildConfigSource(() => ({ tempChat: { tempRoot: '/var/t' }, sorting: {} }), baseConfig);
  const snap = source();
  assert.equal(snap.tempChat.tempRoot, '/var/t');
  assert.equal(snap.tempChat.enabled, true); // отсутствует → базовый
  assert.equal(snap.tempChat.warnOnCreate, true);
  assert.equal(snap.sorting.enabled, true);
});

// РЕПЛИКА refreshConfig (lib/index.js, строки 70-81): копирует ТОЛЬКО редактируемые
// поля; resolvedTempRoot не попадает в config.tempChat (иначе — зацикливание).
function applyRefresh(config, configSource) {
  const next = configSource();
  Object.assign(config.tempChat, {
    enabled: next.tempChat.enabled,
    tempRoot: next.tempChat.tempRoot,
    warnOnCreate: next.tempChat.warnOnCreate,
  });
  Object.assign(config.sorting, next.sorting);
}

test('refreshConfig: копирует редактируемые поля, resolvedTempRoot — нет', () => {
  const config = { tempChat: { enabled: true, tempRoot: '', warnOnCreate: true }, sorting: { enabled: true } };
  const source = buildConfigSource(() => ({
    tempChat: { enabled: false, tempRoot: 'D:\\scratch', warnOnCreate: false, resolvedTempRoot: 'D:\\scratch' },
    sorting: { enabled: false },
  }), config);
  applyRefresh(config, source);
  assert.deepEqual(config.tempChat, { enabled: false, tempRoot: 'D:\\scratch', warnOnCreate: false });
  assert.equal('resolvedTempRoot' in config.tempChat, false); // ключ контрактный
  assert.deepEqual(config.sorting, { enabled: false });
});

// ---------- 8. Клиентские сторы: volatile не пишет localStorage ----------

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _dump: () => { const raw = map.get('dsh-plugin-chat-organizer.state.v1'); return raw ? JSON.parse(raw) : null; },
  };
}

async function loadClient(storage) {
  globalThis.window = { localStorage: storage };
  return import('../src/client.js');
}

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
  assert.ok(created[0].startsWith('D:/resolved-root/'), `cwd из resolvedTempRoot: ${created[0]}`);
  // persist-стор записался и содержит temp-метку…
  const dump = storage._dump();
  assert.ok(dump, 'persisted-стор должен был записаться');
  assert.ok(dump.tempMarks['s-temp-1'], 'temp-метка должна попасть в localStorage');
  // …а volatile-поля (text/at статуса) — нет
  assert.ok(!('text' in dump), 'volatile-состояние (status text) НЕ должно попадать в localStorage');
  assert.ok(!('at' in dump), 'volatile-состояние (status at) НЕ должно попадать в localStorage');
});

test('client: syncFromSettings переносит resolvedTempRoot → createTempChat строит cwd из него', async () => {
  const storage = makeMemoryStorage();
  const client = await loadClient(storage);
  // Симуляция settingsBackend: через клиентский apply(ctx) с фейковым settingsScope.
  const listeners = [];
  const settings = {
    getSnapshot: () => ({ status: 'ready', value: {
      tempChat: { enabled: true, tempRoot: '', warnOnCreate: false, resolvedTempRoot: 'D:\\resolved-root' },
      sorting: { enabled: true },
    } }),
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
  const created = [];
  const id = await client.createTempChat({ create: async ({ cwd }) => { created.push(cwd); return 's2'; }, open: async () => {} });
  assert.equal(id, 's2');
  assert.ok(created[0].startsWith('D:/resolved-root/'), `cwd из resolvedTempRoot: ${created[0]}`);
  // warnOnCreate синкается в persist-стор (видно в дампе)
  const dump = storage._dump();
  assert.equal(dump.warnOnCreate, false, 'syncFromSettings должен синкать warnOnCreate');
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
