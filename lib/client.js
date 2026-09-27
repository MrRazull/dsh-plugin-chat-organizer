// Сгенерировано scripts/build-client.mjs из src/purity.js + src/client.js.
// Не редактируйте вручную.
window.__ModuleLoader__.load({ id: 'dsh-plugin-chat-organizer', factory: (require) => {
  const module = { exports: {} };
  const exports = module.exports;
// Чистые функции группировки и сортировки. Без React и ctx — тестируются node --test.
// Инлайнятся в клиентский бандл (scripts/build-client.mjs) — единая реализация.

const PRIORITY_LEVELS = { pinned: 2, high: 1, normal: 0 };
const PRIORITY_ORDER_LIST = ['pinned', 'high', 'normal'];
const settingsMutationQueues = new WeakMap();

// SettingsScopeController.mutate() resolves even when Host refuses a write:
// the controller reloads the latest view and settles without throwing. Verify
// the committed value from that view before a caller clears its draft.
async function mutateAndConfirm(settings, ops, before, valuePath, expectedValue, { guard } = {}) {
  const previous = settingsMutationQueues.get(settings) ?? Promise.resolve();
  const operation = previous.catch(() => {}).then(async () => {
    // Distinct controls can save against the same rendered revision. Read the
    // latest ready snapshot after earlier writes finish, then apply this patch
    // on it. A field guard protects an edited draft while allowing unrelated
    // settings (such as warnOnCreate) to advance the same snapshot revision.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const base = settings.getSnapshot?.();
      if (base?.status !== 'ready') return { ok: false, conflict: false, snapshot: base ?? before };
      if (guard && !Object.is(readSnapshotPath(base, guard.path), guard.value)) {
        return { ok: false, conflict: true, snapshot: base, skipped: true };
      }

      await settings.mutate(ops, base.revision);
      const snapshot = settings.getSnapshot?.();
      const actual = readSnapshotPath(snapshot, valuePath);
      const ok = snapshot?.status === 'ready' && Object.is(actual, expectedValue);
      if (ok) return { ok: true, conflict: false, snapshot };
      if (snapshot?.status !== 'ready') return { ok: false, conflict: false, snapshot };

      if (guard && !Object.is(readSnapshotPath(snapshot, guard.path), guard.value)) {
        return { ok: false, conflict: true, snapshot };
      }

      // A rival warning-only write can invalidate a root mutation's revision.
      // If the guarded root itself is unchanged, retry the patch on the fresh
      // revision instead of reporting a false conflict or losing the draft.
      if (Object.is(snapshot.revision, base.revision) || attempt === 2) {
        return { ok: false, conflict: false, snapshot };
      }
    }
    return { ok: false, conflict: false, snapshot: settings.getSnapshot?.() };
  });
  settingsMutationQueues.set(settings, operation.then(() => {}, () => {}));
  return operation;
}

function readSnapshotPath(snapshot, path) {
  let value = snapshot?.value;
  for (const key of path ?? []) value = value?.[key];
  return value;
}

// Once an async save completes, clear only the exact draft revision it saved.
// If the user typed while it was pending, preserve that draft and base its next
// save on the root value the server just confirmed.
function finishTempRootDraftSave(submittedRevision, currentRevision, currentDraft, latestRoot) {
  return submittedRevision === currentRevision
    ? { draft: undefined, baseRoot: undefined }
    : { draft: currentDraft, baseRoot: latestRoot };
}

// A pending/error list snapshot is not proof that old session ids are dead.
// Prune metadata only after the host has delivered an authoritative ready list.
function pruneSessionMetadata(state, list, now = Date.now()) {
  if (list?.phase !== 'ready') return undefined;

  const alive = new Set(Object.keys(list.byId ?? {}));
  const tempCutoff = now - 7 * 86400000;
  const prioritiesCutoff = now - 30 * 86400000;
  const tempMarks = Object.create(null);
  const priorities = Object.create(null);
  let tempMarksChanged = false;
  let prioritiesChanged = false;

  for (const [id, mark] of Object.entries(state.tempMarks ?? {})) {
    if (alive.has(id) || (mark.createdAt ?? 0) >= tempCutoff) tempMarks[id] = mark;
    else tempMarksChanged = true;
  }
  for (const [id, priority] of Object.entries(state.priorities ?? {})) {
    if (alive.has(id) || (priority.updatedAt ?? 0) >= prioritiesCutoff) priorities[id] = priority;
    else prioritiesChanged = true;
  }

  if (!tempMarksChanged && !prioritiesChanged) return undefined;
  const next = {};
  if (tempMarksChanged) next.tempMarks = tempMarks;
  if (prioritiesChanged) next.priorities = priorities;
  return next;
}

// Группы дат: bounds — границы дня в мс (для подстановки в тестах).
function dateBucketOf(updatedAt, now = Date.now(), bounds = dayBounds(now)) {
  const t = typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : 0;
  if (t >= bounds.todayStart) return 'today';
  if (t >= bounds.yesterdayStart) return 'yesterday';
  if (t >= bounds.weekStart) return 'week';
  return 'earlier';
}

function dayBounds(now = Date.now()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const todayStart = d.getTime();
  const yesterday = new Date(d);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStart = yesterday.getTime();
  // Понедельник текущей недели.
  const dow = (d.getDay() + 6) % 7;
  const week = new Date(d);
  week.setDate(week.getDate() - dow);
  const weekStart = week.getTime();
  return { todayStart, yesterdayStart, weekStart };
}

const DATE_GROUP_LABELS = {
  today: 'Сегодня',
  yesterday: 'Вчера',
  week: 'На этой неделе',
  earlier: 'Ранее',
};

function emptyPriorityListMessage(phase, query) {
  if (phase === 'pending') {
    return 'Список чатов ещё не загружен. Если он не появится, обновите страницу.';
  }
  const normalizedQuery = typeof query === 'string' ? query.trim() : '';
  return normalizedQuery
    ? `Ничего не найдено по фильтру «${normalizedQuery}».`
    : 'Нет чатов для отображения.';
}

function priorityOf(sessionId, priorities) {
  const entry = priorities && Object.prototype.hasOwnProperty.call(priorities, sessionId)
    ? priorities[sessionId]
    : undefined;
  if (!entry || typeof entry !== 'object') return 'normal';
  if (typeof entry.level === 'string') {
    return Object.prototype.hasOwnProperty.call(PRIORITY_LEVELS, entry.level) ? entry.level : 'normal';
  }
  // Обратная совместимость со старым форматом {priority: number}.
  if (typeof entry.priority === 'number') {
    const match = Object.entries(PRIORITY_LEVELS).find(([, value]) => value === entry.priority);
    return match?.[0] ?? 'normal';
  }
  return 'normal';
}

// Subagent sessions belong to delegated work, while ordinary fork chats can
// also carry parentId. Filter only the explicit host subagent origin.
function filterVisibleSessions(sessions, archivedSessionIds = [], currentId) {
  const archived = new Set(archivedSessionIds ?? []);
  return sessions.filter((session) => session.origin !== 'subagent'
    && !archived.has(session.id)
    && (!session.blank || session.id === currentId));
}

// Главная функция: список сессий + карта приоритетов → группы.
// Возвращает [{ key, priority, label, dateKey, sessions }] —
// сначала по приоритету (pinned→high→normal), внутри — по дате (сегодня→ранее),
// внутри дат — по свежести (updatedAt desc).
function buildPriorityGroups(sessions, priorities, now = Date.now()) {
  const rows = sessions.map((session) => ({
    id: session.id,
    title: session.title ?? session.displayTitle ?? '',
    updatedAt: session.updatedAt ?? 0,
    running: !!session.running,
    blank: !!session.blank,
    completed: !!session.completed,
    priority: priorityOf(session.id, priorities),
    isTemp: !!session.isTemp,
  }));
  const bounds = dayBounds(now);
  const groups = [];
  for (const priority of PRIORITY_ORDER_LIST) {
    const byPriority = rows.filter((row) => row.priority === priority);
    if (byPriority.length === 0) continue;
    const byDate = { today: [], yesterday: [], week: [], earlier: [] };
    for (const row of byPriority) byDate[dateBucketOf(row.updatedAt, now, bounds)].push(row);
    for (const dateKey of ['today', 'yesterday', 'week', 'earlier']) {
      const list = byDate[dateKey];
      if (list.length === 0) continue;
      list.sort((a, b) => (b.updatedAt - a.updatedAt) || (a.id < b.id ? -1 : 1));
      groups.push({
        key: `${priority}:${dateKey}`,
        priority,
        dateKey,
        label: priority === 'normal'
          ? DATE_GROUP_LABELS[dateKey]
          : `${DATE_GROUP_LABELS[dateKey]} · ${priority === 'pinned' ? 'Pinned' : 'High'}`,
        sessions: list,
      });
    }
  }
  return groups;
}

// Детектор temp-чата: exact server-resolved root после загрузки настроек;
// folder-name fallback только пока server root ещё неизвестен.
function isTempCwd(cwd, resolvedRoot, platform) {
  if (typeof cwd !== 'string' || !cwd) return false;
  const windows = platform === 'win32'
    || (platform === undefined && (isWindowsAbsolute(cwd) || isWindowsAbsolute(resolvedRoot)));
  const normalize = (value) => {
    const path = windows ? value.replace(/[\\/]+/g, '/').toLowerCase() : value;
    return trimTrailingSeparators(path, windows);
  };
  const normalizedCwd = normalize(cwd);
  const root = typeof resolvedRoot === 'string' && resolvedRoot.trim()
    ? normalize(resolvedRoot.trim())
    : '';

  if (root) {
    // Once the server has supplied its resolved root, only that exact tree is
    // authoritative. A normal project may itself be named dsh-temp-chats.
    return isSamePathOrChild(normalizedCwd, root);
  }

  // Before settings load, the server temp root is unknown. Keep the historical
  // folder-name fallback, respecting POSIX case and literal backslashes.
  return /(^|\/)dsh-temp-chats(\/|$)/.test(normalizedCwd);
}

function isWindowsAbsolute(value) {
  return typeof value === 'string'
    && (/^[a-zA-Z]:[\\/]/.test(value) || /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(value));
}

function trimTrailingSeparators(value, windows) {
  if (!windows && /^\/+$/.test(value)) return '/';
  if (windows && /^[a-z]:\/$/i.test(value)) return value;
  return value.replace(/\/+$/, '');
}

function isSamePathOrChild(cwd, root) {
  if (cwd === root) return true;
  const prefix = root.endsWith('/') ? root : `${root}/`;
  return cwd.startsWith(prefix);
}

// Валидация пользовательского temp-корня (клиент/сервер): только абсолютный
// путь без %-переменных. Иначе — fallback (системный temp).
function validAbsoluteTempRoot(configured, fallbackRoot) {
  if (typeof configured !== 'string') return fallbackRoot;
  const trimmed = configured.trim();
  if (!trimmed || trimmed.includes('%')) return fallbackRoot;
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\')) return trimmed;
  return fallbackRoot;
}

const React = require('react');


const inject = [
  'commandUi',
  'sessions',
  'slots',
  'settingsScope',
  'workspaces',
];

const SETTINGS_NAMESPACE = 'dsh-chat-organizer';
const STATE_KEY = 'dsh-plugin-chat-organizer.state.v1';

// ---------- localStorage-состояние (приоритеты + temp-метки) ----------

function loadLocalState() {
  try {
    const raw = window.localStorage.getItem(STATE_KEY);
    if (!raw) return defaultLocalState();
    const parsed = JSON.parse(raw);
    return {
      priorities: sanitizePriorities(parsed?.priorities),
      tempMarks: sanitizeTempMarks(parsed?.tempMarks),
      priorityOrder: !!parsed.priorityOrder,
      // warnOnCreate belongs to server settings. Ignore the old localStorage
      // copy so a stale browser value cannot override the current setting.
      warnOnCreate: true,
      // tempRootResolved НЕ восстанавливаем из localStorage: устаревший
      // сохранённый корень может создать temp-чат в давно сменённой папке,
      // если серверная секция недоступна. Значение живёт только в памяти,
      // после перезагрузки ждём свежего синка от сервера.
      tempRootResolved: '',
      // Server-owned gates всегда начинаются с доступного default и меняются
      // только после получения server snapshot. Старый localStorage их не задаёт.
      tempEnabled: true,
      sortingEnabled: true,
    };
  } catch {
    return defaultLocalState();
  }
}

function defaultLocalState() {
  return {
    priorities: {},
    tempMarks: {},
    priorityOrder: false,
    warnOnCreate: true,
    tempRootResolved: '',
    tempEnabled: true,
    sortingEnabled: true,
  };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isErrorStatus(text) {
  return /не удалось|не удалась|не удался|не загрузил|не доступен|недоступно|не найден|не подтвердил|не сохранено|конфликт|ошибка/i.test(text);
}

function sanitizePriorities(value) {
  const result = Object.create(null);
  if (!isRecord(value)) return result;
  for (const [sessionId, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue;
    let level;
    if (typeof entry.level === 'string') {
      if (!Object.prototype.hasOwnProperty.call(PRIORITY_LEVELS, entry.level) || entry.level === 'normal') continue;
      level = entry.level;
    } else if (typeof entry.priority === 'number') {
      level = Object.entries(PRIORITY_LEVELS).find(([, priority]) => priority === entry.priority)?.[0];
      if (!level || level === 'normal') continue;
    } else {
      continue;
    }
    result[sessionId] = {
      level,
      priority: PRIORITY_LEVELS[level],
      updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
    };
  }
  return result;
}

function sanitizeTempMarks(value) {
  const result = Object.create(null);
  if (!isRecord(value)) return result;
  for (const [sessionId, mark] of Object.entries(value)) {
    if (!isRecord(mark) || typeof mark.tempPath !== 'string' || !Number.isFinite(mark.createdAt)) continue;
    result[sessionId] = { tempPath: mark.tempPath, createdAt: mark.createdAt };
  }
  return result;
}

function saveLocalState(state) {
  // Server-owned settings and resolved paths stay in memory only. In
  // particular, an old browser snapshot must not choose a future temp cwd or
  // gate features while the server settings snapshot is unavailable.
  const {
    tempRootResolved: _omitRoot,
    warnOnCreate: _omitWarning,
    tempEnabled: _omitTempGate,
    sortingEnabled: _omitSortingGate,
    ...persisted
  } = state;
  try {
    window.localStorage.setItem(STATE_KEY, JSON.stringify(persisted));
  } catch {
    // localStorage может быть недоступен (priv mode) — просто работаем в памяти.
  }
}

// Стор персистентного состояния (это — localStorage).
function createPersistedStore(initial) {
  let state = initial;
  const listeners = new Set();
  return {
    get() { return state; },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      state = { ...state, ...next };
      saveLocalState(state);
      for (const listener of listeners) listener();
    },
  };
}

// Летучий стор (runtime-каналы: статусы, флаги). localStorage не трогает:
// запись статуса не должна затирать/перезаписывать персистентное состояние.
function createVolatileStore(initial) {
  let state = initial;
  const listeners = new Set();
  return {
    get() { return state; },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    },
  };
}

const store = createPersistedStore(loadLocalState());

function setPriority(sessionId, level) {
  const priorities = Object.assign(Object.create(null), store.get().priorities);
  if (level === 'normal') delete priorities[sessionId];
  else priorities[sessionId] = { level, priority: level === 'pinned' ? 2 : 1, updatedAt: Date.now() };
  store.set({ priorities });
}

function setPriorityOrder(enabled) {
  store.set({ priorityOrder: !!enabled });
}

function useStore() {
  return React.useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.get(),
    () => store.get(),
  );
}

// ---------- Сессии через внешний стор DSH ----------

function useSessions(sessions) {
  const list = React.useSyncExternalStore(
    (listener) => sessions.list.subscribe(listener),
    () => sessions.list.getSnapshot(),
    () => sessions.list.getSnapshot(),
  );
  return list;
}

function useWorkspaces(workspaces) {
  return React.useSyncExternalStore(
    (listener) => workspaces.list.subscribe(listener),
    () => workspaces.list.getSnapshot(),
    () => workspaces.list.getSnapshot(),
  );
}

// ---------- Компоненты ----------

// Общий видимый статус temp-чата: потребляется кнопкой в футере сайдбара и
// работает одинаково для кнопки и команды /temp (в отличие от console.warn).
const statusStore = createVolatileStore({ text: '', at: 0 });

function publishStatus(text) {
  statusStore.set({ text: String(text), at: Date.now() });
}

function useStatus() {
  return React.useSyncExternalStore(
    (listener) => statusStore.subscribe(listener),
    () => statusStore.get(),
    () => statusStore.get(),
  );
}

// Мьютекс: два быстрых вызова (кнопка + /temp) не должны плодить чаты.
let tempChatInFlight = false;

// Создание temp-чата. Сервер сам создаёт директорию cwd (mkdir recursive).
async function createTempChat(sessions) {
  const state = store.get();
  if (tempChatInFlight) {
    publishStatus('Создание temp-чата уже выполняется…');
    return undefined;
  }
  if (state.tempEnabled === false) {
    publishStatus('Temp-чаты выключены в настройках (Settings → Чаты).');
    return undefined;
  }
  tempChatInFlight = true;
  try {
    const root = envTempDir();
    if (root === undefined) {
      publishStatus('Настройки плагина ещё не загрузились (tempRoot). Повторите через пару секунд.');
      return undefined;
    }
    const id = window.crypto?.randomUUID?.()
      ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    // <tempRoot>/<id>: пустая папка в системном temp — агент работает в
    // песочнице ОС-темпа, ничего пользовательского не трогаем.
    const cwd = [root, id].join('/');
    const sessionId = await sessions.create({ cwd });
    markTemp(sessionId, cwd);
    try {
      await sessions.open(sessionId);
    } catch (openError) {
      publishStatus(`Создан temp-чат 🕒 ${cwd} — но не удалось его открыть: ${openError instanceof Error ? openError.message : String(openError)}`);
      return sessionId;
    }
    publishStatus(store.get().warnOnCreate
      ? 'Создан temp-чат во временной папке 🕒 — ОС может удалить файлы. Не храните там ценное.'
      : 'Создан temp-чат (временная папка).');
    return sessionId;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    publishStatus(`Не удалось создать temp-чат: ${message}`);
    return undefined;
  } finally {
    tempChatInFlight = false;
  }
}

function envTempDir() {
  // Единственный источник — resolvedTempRoot из серверного settings-снапшота
  // (syncFromSettings). Пользовательский драфт сюда попасть не может.
  const resolved = store.get().tempRootResolved;
  if (resolved && resolved.trim()) {
    const root = resolved.trim();
    // Backslashes are legal filename characters in POSIX paths. Strip them
    // only from server-resolved Windows roots; appending `/id` works on both.
    const windowsRoot = /^[a-zA-Z]:[\\/]/.test(root) || root.startsWith('\\\\') || root.startsWith('\\');
    return windowsRoot ? root.replace(/[\\/]+$/, '') : root.replace(/\/+$/, '');
  }
  return undefined; // settings ещё не пришли — создать temp-чат честно нельзя
}

function markTemp(sessionId, tempPath) {
  const tempMarks = Object.assign(Object.create(null), store.get().tempMarks);
  tempMarks[sessionId] = { tempPath, createdAt: Date.now() };
  store.set({ tempMarks });
  pruneStaleState();
}

// Гигиена localStorage: temp-метки старше 30 дней (по createdAt) выпиливаем,
// чтобы словарь не рос бесконечно даже у тех, кто никогда не открывает
// сортировку (useEffect-чистка в PriorityBrowser покрывает только живые
// сессии при открытом браузере, эта — исторический хвост).
function pruneStaleState() {
  const state = store.get();
  const cutoff = Date.now() - 30 * 86400000;
  const marks = Object.create(null);
  let changed = false;
  for (const [id, mark] of Object.entries(state.tempMarks)) {
    if (isRecord(mark) && Number.isFinite(mark.createdAt) && mark.createdAt >= cutoff) marks[id] = mark;
    else changed = true;
  }
  if (changed) store.set({ tempMarks: marks });
}

function TempChatButton({ sessions, wide = true }) {
  const [pending, setPending] = React.useState(false);
  const status = useStatus();
  const state = useStore();
  if (state.tempEnabled === false) return null;
  // Последнее сообщение temp-чата видно рядом с кнопкой (не только в консоли).
  const hasStatus = !!status.text;
  const failed = isErrorStatus(status.text);
  const recentStatus = hasStatus
    ? React.createElement('span', {
      role: failed ? 'alert' : 'status',
      'aria-label': status.text,
      'aria-live': failed ? 'assertive' : 'polite',
      title: status.text,
      style: {
        fontSize: wide ? 11 : 14, opacity: .9, maxWidth: wide ? 230 : 24,
        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, minWidth: 0,
        color: failed ? 'var(--dsw-alias-state-danger-primary, #d44)' : 'inherit',
        ...(wide ? {} : {
          position: 'absolute', right: -2, top: -2, width: 16, height: 16,
          borderRadius: '50%', background: 'var(--dsw-alias-bg-base, #fff)',
          border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))',
          zIndex: 1,
        }),
      },
    }, wide ? React.createElement(React.Fragment, null,
      React.createElement('span', {
        style: {
          flex: '1 1 auto', minWidth: 0,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        },
        title: status.text,
      }, status.text),
      React.createElement('button', {
        type: 'button',
        'aria-label': 'Скрыть сообщение temp-чата',
        title: 'Скрыть сообщение',
        onClick: () => statusStore.set({ text: '', at: Date.now() }),
        style: {
          border: 'none', background: 'transparent', color: 'inherit',
          cursor: 'pointer', padding: '4px 6px', fontSize: 12, lineHeight: 1,
          flex: '0 0 auto', borderRadius: 6,
        },
      }, '✕'),
    ) : (failed ? '!' : '·'))
    : null;
  return React.createElement('div', {
    style: wide
      ? { display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: 8, minWidth: 0, width: '100%' }
      : { position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', width: 36, height: 36, flex: '0 0 36px' },
  },
    React.createElement('button', {
      type: 'button',
      title: 'Новый чат без папки проекта (temp cwd)',
      'aria-label': pending ? 'Создание temp-чата' : 'Создать temp-чат',
      disabled: pending,
      style: {
        padding: wide ? '6px 12px' : '0',
        width: wide ? undefined : 36,
        height: wide ? undefined : 36,
        boxSizing: 'border-box',
        borderRadius: 8,
        border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))',
        color: 'inherit',
        background: 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.08))',
        cursor: pending ? 'wait' : 'pointer',
        whiteSpace: 'nowrap',
        minWidth: wide ? undefined : 36,
      },
      onClick: async () => {
        setPending(true);
        try {
          await createTempChat(sessions);
        } finally {
          setPending(false);
        }
      },
    }, pending ? (wide ? 'Создаю…' : '…') : (wide ? '+ Temp-чат' : '+')),
    recentStatus,
  );
}

// Sits in the persistent footer action slot, so the mode can be enabled even
// while the priority browser is unmounted. In the narrow rail the checkbox
// stays visible and its icon supplies a compact label.
function PriorityToggle({ wide = true }) {
  const state = useStore();
  const disabled = state.sortingEnabled === false;
  return React.createElement('label', {
    title: disabled
      ? 'Сортировка выключена в Settings → Чаты'
      : 'Включить/выключить сортировку «по приоритету»',
    style: {
      display: 'flex', alignItems: 'center', justifyContent: wide ? 'flex-start' : 'center',
      gap: wide ? 6 : 0, padding: wide ? '6px 8px' : 0,
      width: wide ? '100%' : 36, height: wide ? undefined : 36,
      boxSizing: 'border-box', minWidth: wide ? 0 : 36, minHeight: wide ? 32 : 36,
      borderRadius: 8, cursor: disabled ? 'not-allowed' : 'pointer',
      color: 'var(--dsw-alias-label-secondary, inherit)', fontSize: 12,
    },
  },
    React.createElement('input', {
      type: 'checkbox',
      checked: !!state.priorityOrder,
      disabled,
      'aria-label': 'Сортировка «по приоритету»',
      style: wide ? undefined : { width: 14, height: 14, margin: 0, flex: '0 0 auto' },
      onChange: (event) => setPriorityOrder(event.target.checked),
    }),
    wide
      ? 'Приоритеты'
      : React.createElement('span', { 'aria-hidden': true, style: { fontSize: 14 } }, '↕'),
  );
}

function FooterActions({ sessions, wide = true }) {
  return React.createElement('div', {
    role: 'group',
    'aria-label': 'Действия с чатами',
    style: {
      display: 'flex', flexDirection: 'column', alignItems: wide ? 'stretch' : 'center',
      gap: 4, width: wide ? '100%' : 36, maxWidth: wide ? undefined : 36,
      minWidth: wide ? 0 : 36, boxSizing: 'border-box',
    },
  },
    React.createElement(TempChatButton, { sessions, wide }),
    React.createElement(PriorityToggle, { wide }),
  );
}

// Контекстное меню приоритета — маленький абсолютный popup. Помимо уровней
// приоритета содержит действия приоритетного режима: переименовать, fork,
// архивировать — чтобы их не терялось при включённой сортировке.
function PriorityMenu({ sessionId, current, onPick, onAction, onClose, pos, title }) {
  const ref = React.useRef(null);
  const [renaming, setRenaming] = React.useState(false);
  const [renameDraft, setRenameDraft] = React.useState(title ?? '');
  const [menuError, setMenuError] = React.useState('');
  React.useEffect(() => {
    const close = () => onClose?.();
    const onDoc = (event) => {
      if (ref.current && !ref.current.contains(event.target)) close();
    };
    const onKey = (event) => {
      if (event.key === 'Escape') close();
    };
    ref.current?.querySelector('button')?.focus();
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, []);
  const items = [['pinned', '📌 Pinned'], ['high', '⬆ High'], ['normal', 'Обычный']];
  const actions = [
    ['rename', '✏️ Переименовать'],
    ['fork', '⑂ Дублировать'],
    ['archive', '🗂 В архив'],
  ];
  const run = (kind) => {
    if (kind === 'rename') {
      setRenaming(true);
      setMenuError('');
      return;
    }
    onAction?.(kind);
    onClose?.();
  };
  const commitRename = () => {
    const next = renameDraft.trim();
    if (!next) {
      setMenuError('Введите название');
      return;
    }
    onAction?.('rename', next);
    setRenaming(false);
    onClose?.();
  };
  // Не даём меню уйти за край экрана.
  const clampedLeft = Math.min(Math.max(pos?.x ?? 100, 4), Math.max(window.innerWidth - 190, 4));
  const clampedTop = Math.min(Math.max(pos?.y ?? 100, 4), Math.max(window.innerHeight - 260, 4));
  return React.createElement('div', {
    ref,
    role: 'menu',
    'aria-label': 'Действия с чатом',
    style: {
      position: 'fixed',
      left: clampedLeft,
      top: clampedTop,
      zIndex: 1000,
      display: 'grid',
      background: 'var(--dsw-alias-button-elevated-fill, #fff)',
      color: 'var(--dsw-alias-label-primary, inherit)',
      border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))',
      borderRadius: 10,
      padding: 4,
      gap: 2,
      minWidth: 170,
      boxShadow: '0 4px 16px rgba(0,0,0,.2)',
    },
  },
    renaming && React.createElement('div', { style: { display: 'grid', gap: 4, padding: 4 } },
      React.createElement('input', {
        autoFocus: true,
        type: 'text',
        value: renameDraft,
        onChange: (event) => setRenameDraft(event.target.value),
        onKeyDown: (event) => {
          if (event.key === 'Enter') commitRename();
          if (event.key === 'Escape') setRenaming(false);
        },
        style: {
          padding: '6px 8px', borderRadius: 6,
          border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))',
          color: 'inherit', background: 'var(--dsw-alias-bg-base, transparent)',
        },
      }),
      React.createElement('small', {
        role: menuError ? 'alert' : undefined,
        'aria-live': menuError ? 'assertive' : undefined,
        'aria-label': menuError || undefined,
        style: { opacity: .7 },
      }, menuError || 'Enter — сохранить'),
    ),
    !renaming && React.createElement(React.Fragment, null,
      items.map(([level, label]) => React.createElement('button', {
        key: level,
        type: 'button',
        role: 'menuitem',
        onClick: () => { onPick(level); onClose?.(); },
        style: {
          textAlign: 'left',
          padding: '6px 10px',
          border: 'none',
          borderRadius: 6,
          background: current === level ? 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.15))' : 'transparent',
          color: 'inherit',
          cursor: 'pointer',
          fontWeight: current === level ? 600 : 400,
        },
      }, label)),
      React.createElement('div', { style: { height: 1, background: 'var(--dsw-alias-border-l2, rgba(127,127,127,.25))', margin: '4px 6px' } }),
      actions.map(([kind, label]) => React.createElement('button', {
        key: kind,
        type: 'button',
        onClick: () => run(kind),
        style: {
          textAlign: 'left',
          padding: '6px 10px',
          border: 'none',
          borderRadius: 6,
          background: 'transparent',
          color: 'inherit',
          cursor: 'pointer',
          fontWeight: 400,
        },
      }, label)),
    ),
  );
}

// Строка чата в приоритетном браузере.
function SessionRow({ row, current, onOpen, onMenu }) {
  const selected = row.id === current;
  const label = row.title || (row.blank ? 'Новый чат' : row.id);
  const titleParts = [
    label,
    row.isTemp ? '· temp-чат (временная папка)' : '',
    '· правый клик или Shift+F10 — приоритет и действия',
  ].filter(Boolean).join(' ');
  return React.createElement('button', {
    type: 'button',
    'aria-label': label,
    'aria-haspopup': 'menu',
    'aria-current': selected ? 'page' : undefined,
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 6,
      padding: '0 8px',
      height: 32,
      width: '100%',
      border: 'none',
      cursor: 'pointer',
      userSelect: 'none',
      borderRadius: 8,
      background: selected ? 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.15))' : 'transparent',
      color: 'inherit',
      font: 'inherit',
      textAlign: 'left',
    },
    onClick: () => onOpen(row.id),
    onKeyDown: (event) => handleContextMenuKey(event, row, onMenu),
    onContextMenu: (event) => {
      event.preventDefault();
      event.stopPropagation();
      onMenu(event, row);
    },
    title: titleParts,
  },
    React.createElement('span', {
      title: row.running ? 'Агент выполняется' : undefined,
      style: {
        width: 7, height: 7, borderRadius: '50%', flex: '0 0 auto',
        background: row.running ? 'var(--dsw-alias-state-business-primary, #3fbf6e)' : 'transparent',
      },
    }),
    React.createElement('span', { style: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 14 } },
      row.priority === 'pinned' ? '📌 ' : row.priority === 'high' ? '⬆ ' : '',
      row.isTemp ? '🕒 ' : '',
      row.title || (row.blank ? 'Новый чат' : row.id)),
  );
}

function handleContextMenuKey(event, row, onMenu) {
  if (event.key === 'ContextMenu' || event.key === 'Menu' || (event.key === 'F10' && event.shiftKey)) {
    event.preventDefault();
    event.stopPropagation();
    onMenu(event, row);
  }
}

function increasedForkTitle(title) {
  const ascii = /^(.*?)\((\d+)\)$/u.exec(title);
  if (ascii?.[1] !== undefined && ascii[2] !== undefined) return `${ascii[1]}(${BigInt(ascii[2]) + 1n})`;
  const fullWidth = /^(.*?)（(\d+)）$/u.exec(title);
  if (fullWidth?.[1] !== undefined && fullWidth[2] !== undefined) return `${fullWidth[1]}（${BigInt(fullWidth[2]) + 1n}）`;
  return `${title} (1)`;
}

// The host's fork({ increaseTitle: true }) creates the child first, then
// renames it and can throw before returning the new id. Fork without that
// option so the child is always addressable, open it, then rename best-effort.
async function forkSessionSafely(sessions, source, openSession, reportStatus) {
  const childId = await sessions.fork({ sessionId: source.id });
  if (!childId) return undefined;

  let opened = false;
  try {
    opened = (await openSession(childId)) === true;
  } catch {
    // The list still contains the child id even if opening it failed.
  }

  if (typeof source.title !== 'string' || !source.title.trim()) return childId;
  try {
    const childSession = sessions.binding?.(childId)?.session;
    if (typeof childSession?.rename !== 'function') return childId;
    const result = await childSession.rename(increasedForkTitle(source.title));
    if (result?.ok === false) {
      const openText = opened ? 'создан и открыт' : 'создан, но открыть его не удалось';
      reportStatus(`Форк ${openText}, но переименование не удалось: ${result.error?.message ?? 'отклонено хостом'}`);
    }
  } catch (error) {
    const openText = opened ? 'создан и открыт' : 'создан, но открыть его не удалось';
    const message = error instanceof Error ? error.message : String(error);
    reportStatus(`Форк ${openText}, но переименование не удалось: ${message}`);
  }
  return childId;
}

// Наш браузер поверх sessions.list (режим «по приоритету»).
function PriorityBrowser({ sessions, workspaces, wide = true, expandSidebar }) {
  const state = useStore();
  const list = useSessions(sessions);
  const wsSnapshot = useWorkspaces(workspaces); // архивация отражается live
  const [menu, setMenu] = React.useState(null); // { row, x, y }
  const [query, setQuery] = React.useState('');
  const [dateRefreshKey, setDateRefreshKey] = React.useState(() => localDateToken());
  const [actionStatus, setActionStatus] = React.useState('');

  // Recompute date buckets at local midnight even when the session list stays
  // unchanged. Focus/visibility events also catch a suspended background tab.
  React.useEffect(() => {
    let timer;
    const refresh = () => setDateRefreshKey(localDateToken());
    const schedule = () => {
      const now = new Date();
      const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
      timer = window.setTimeout(() => {
        refresh();
        schedule();
      }, Math.max(1, nextMidnight - Date.now() + 25));
    };
    const resume = () => refresh();
    schedule();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('focus', resume);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('focus', resume);
    };
  }, []);

  // Гигиена tempMarks: держим только метки живых сессий + 7 дней запаса,
  // чтобы localStorage не рос бесконечно и квота не умирала молча.
  React.useEffect(() => {
    const changes = pruneSessionMetadata(store.get(), list);
    if (changes) store.set(changes);
  }, [list]);

  const groups = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = filterVisibleSessions(
      Object.values(list.byId ?? {}),
      wsSnapshot?.archivedSessionIds,
      list.current,
    )
      .map((s) => ({
        id: s.id,
        title: s.title ?? s.displayTitle ?? '',
        updatedAt: s.updatedAt ?? 0,
        running: !!s.running,
        blank: !!s.blank,
        completed: !!s.completed,
        isTemp: isTempSession(s),
      }))
      .filter((row) => !q || `${row.title} ${row.id}`.toLowerCase().includes(q));
    return buildPriorityGroups(rows, state.priorities, Date.now());
  }, [list, wsSnapshot, state.priorities, state.tempMarks, state.tempRootResolved, query, dateRefreshKey]);

  const reportActionStatus = (message) => {
    setActionStatus(message);
    publishStatus(message);
  };
  const sessionIsAvailable = (id) => {
    const latestList = sessions.list.getSnapshot?.() ?? list;
    const latestWorkspaces = workspaces.list.getSnapshot?.() ?? wsSnapshot;
    const archived = new Set(latestWorkspaces?.archivedSessionIds ?? []);
    return !!latestList.byId?.[id] && !archived.has(id);
  };
  const openSession = async (id) => {
    if (!sessionIsAvailable(id)) {
      reportActionStatus('Чат больше не доступен — список обновлён.');
      return false;
    }
    try {
      const result = await sessions.open(id);
      if (result?.ok === false) {
        reportActionStatus(`Не удалось открыть чат: ${result.error?.message ?? 'отклонено хостом'}`);
        return false;
      }
      return true;
    } catch (error) {
      reportActionStatus(`Не удалось открыть чат: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  };
  const runMenuAction = async (kind, payload) => {
    const target = menu?.row;
    if (!target) return;
    // Read both stores at action time: list.byId can still contain a row just
    // archived from another view, while archivedSessionIds has already moved.
    if (!sessionIsAvailable(target.id)) {
      setMenu(null);
      reportActionStatus('Чат больше не доступен — список обновлён.');
      return;
    }
    try {
      if (kind === 'archive') {
        const result = await workspaces.archiveSession(target.id);
        if (result?.ok === false) reportActionStatus(`Архивация не удалась: ${result.error?.message ?? 'отклонено хостом'}`);
      } else if (kind === 'rename') {
        const targetSession = sessions.binding(target.id)?.session;
        if (typeof targetSession?.rename !== 'function') {
          reportActionStatus('Переименование недоступно: сессия не найдена или API отсутствует.');
          return;
        }
        // rename хоста не бросает при ошибке — возвращает {ok:false, error}.
        const result = await targetSession.rename(payload);
        if (result && result.ok === false) {
          reportActionStatus(`Переименование не удалось: ${result.error?.message ?? 'отклонено хостом'}`);
        }
      } else if (kind === 'fork') {
        await forkSessionSafely(sessions, target, openSession, reportActionStatus);
      }
    } catch (error) {
      console.warn('chat-organizer action failed:', kind, error);
      reportActionStatus(`Действие «${kind}» не удалось: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const onMenu = (event, row) => {
    setActionStatus('');
    const hasPointerPosition = Number.isFinite(event.clientX) && Number.isFinite(event.clientY);
    const rect = event.currentTarget?.getBoundingClientRect?.();
    setMenu({
      row,
      x: hasPointerPosition ? event.clientX : rect?.left ?? 100,
      y: hasPointerPosition ? event.clientY : rect?.bottom ?? 100,
    });
  };
  const menuNode = menu && React.createElement(PriorityMenu, {
    key: menu.row.id,
    sessionId: menu.row.id,
    current: menu.row.priority,
    title: menu.row.title,
    onClose: () => setMenu(null),
    onPick: (level) => {
      if (!sessionIsAvailable(menu.row.id)) {
        setMenu(null);
        reportActionStatus('Чат больше не доступен — список обновлён.');
        return;
      }
      if (level !== undefined) setPriority(menu.row.id, level);
    },
    onAction: (kind, payload) => { void runMenuAction(kind, payload); },
    pos: { x: menu.x, y: menu.y },
  });

  const rows = groups.flatMap((group) => group.sessions);
  if (!wide) {
    return React.createElement('div', {
      style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, flex: 1, minHeight: 0, overflowY: 'auto', padding: '4px 0' },
    },
      React.createElement('input', {
        type: 'search',
        'aria-label': 'Фильтр по названию',
        title: query ? `Фильтр: ${query}` : 'Фильтр по названию',
        placeholder: '⌕',
        value: query,
        onChange: (event) => setQuery(event.target.value),
        style: {
          width: 36, height: 30, boxSizing: 'border-box', padding: '2px 4px',
          borderRadius: 7, fontSize: 12, minWidth: 0,
          border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))',
          color: 'inherit', background: 'var(--dsw-alias-bg-base, transparent)',
        },
      }),
      query && React.createElement('button', {
        type: 'button',
        'aria-label': 'Сбросить фильтр',
        title: 'Сбросить фильтр',
        onClick: () => setQuery(''),
        style: { width: 28, height: 24, border: 'none', borderRadius: 6, background: 'transparent', color: 'inherit', cursor: 'pointer' },
      }, '×'),
      React.createElement('ul', {
        'aria-label': 'Чаты по приоритету',
        style: { listStyle: 'none', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, width: '100%', margin: 0, padding: 0 },
      }, rows.map((row) => {
        const label = row.title || (row.blank ? 'Новый чат' : row.id);
        const icon = row.isTemp ? '🕒' : row.priority === 'pinned' ? '📌' : row.priority === 'high' ? '⬆' : '◉';
        return React.createElement('li', { key: row.id, style: { listStyle: 'none', padding: 0 } }, React.createElement('button', {
          type: 'button',
          'aria-label': label,
          'aria-current': row.id === list.current ? 'page' : undefined,
          'aria-haspopup': 'menu',
          title: `${icon} ${label} — нажмите, чтобы открыть и развернуть сайдбар`,
          onClick: () => { expandSidebar?.(); void openSession(row.id); },
          onKeyDown: (event) => handleContextMenuKey(event, row, onMenu),
          onContextMenu: (event) => {
            event.preventDefault();
            event.stopPropagation();
            onMenu(event, row);
          },
          style: {
            display: 'grid', placeItems: 'center', width: 40, height: 40, flex: '0 0 auto',
            borderRadius: 8, border: '1px solid transparent', color: 'inherit',
            background: row.id === list.current ? 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.15))' : 'transparent',
            cursor: 'pointer', fontSize: 16, fontFamily: 'inherit',
          },
        }, icon));
      })),
      rows.length === 0 && React.createElement('span', {
        role: list.phase === 'pending' ? 'status' : undefined,
        'aria-label': emptyPriorityListMessage(list.phase, query),
        'aria-live': list.phase === 'pending' ? 'polite' : undefined,
        title: emptyPriorityListMessage(list.phase, query),
      }, list.phase === 'pending' ? '…' : '·'),
      actionStatus && React.createElement('div', {
        role: isErrorStatus(actionStatus) ? 'alert' : 'status',
        'aria-label': actionStatus,
        'aria-live': isErrorStatus(actionStatus) ? 'assertive' : 'polite',
        title: actionStatus,
        style: { color: 'var(--dsw-alias-state-danger-primary, #d44)', fontSize: 13, padding: 4 },
      }, '!'),
      menuNode,
    );
  }

  return React.createElement('div', {
    style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, padding: '0 8px' },
  },
    // This local toggle remains useful for turning the mode off. The footer
    // toggle is always mounted and handles the transition from the native view.
    React.createElement('label', {
      style: {
        display: 'flex', alignItems: 'center', gap: 6, padding: '6px 4px',
        fontSize: 12, cursor: 'pointer',
        color: 'var(--dsw-alias-label-secondary, inherit)',
      },
    },
      React.createElement('input', {
        type: 'checkbox',
        checked: state.priorityOrder,
        disabled: state.sortingEnabled === false,
        title: state.sortingEnabled === false
          ? 'Сортировка выключена в Settings → Чаты'
          : 'Включите/выключите сортировку «по приоритету»',
        onChange: (event) => store.set({ priorityOrder: event.target.checked }),
      }),
      'Сортировка «по приоритету»'),
    React.createElement('input', {
      type: 'search',
      'aria-label': 'Фильтр по названию',
      placeholder: 'Фильтр по названию…',
      value: query,
      onChange: (event) => setQuery(event.target.value),
      style: {
        margin: '4px 4px 8px', padding: '5px 10px', borderRadius: 8, fontSize: 12,
        border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))',
        color: 'inherit', background: 'var(--dsw-alias-bg-base, transparent)',
      },
    }),
    query && React.createElement('button', {
      type: 'button',
      'aria-label': 'Сбросить фильтр',
      title: 'Сбросить фильтр',
      onClick: () => setQuery(''),
      style: { alignSelf: 'flex-end', margin: '-6px 4px 6px', border: 'none', borderRadius: 6, background: 'transparent', color: 'inherit', cursor: 'pointer' },
    }, 'Сбросить фильтр'),
    actionStatus && React.createElement('div', {
      role: isErrorStatus(actionStatus) ? 'alert' : 'status',
      'aria-label': actionStatus,
      'aria-live': isErrorStatus(actionStatus) ? 'assertive' : 'polite',
      style: { display: 'flex', alignItems: 'center', gap: 6, padding: '4px 6px', color: 'var(--dsw-alias-state-danger-primary, #d44)', fontSize: 12 },
    },
      React.createElement('span', { style: { flex: '1 1 auto' } }, actionStatus),
      React.createElement('button', {
        type: 'button', 'aria-label': 'Скрыть сообщение',
        onClick: () => setActionStatus(''),
        style: { border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer' },
      }, '✕')),
    React.createElement('div', {
      style: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', paddingBottom: 4 },
    },
      groups.length === 0 && React.createElement('div', {
        role: list.phase === 'pending' ? 'status' : undefined,
        'aria-live': list.phase === 'pending' ? 'polite' : undefined,
        style: { padding: '16px 12px', fontSize: 13, opacity: .7 },
      }, emptyPriorityListMessage(list.phase, query)),
      groups.map((group) => React.createElement('section', { key: group.key },
        React.createElement('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: 4, height: 30,
            color: 'var(--dsw-alias-label-tertiary, gray)', fontSize: 12, padding: '0 4px',
          },
        }, group.label),
        React.createElement('ul', {
          'aria-label': group.label,
          style: { listStyle: 'none', margin: 0, padding: 0 },
        }, group.sessions.map((row) => React.createElement('li', {
          key: row.id,
          style: { listStyle: 'none', margin: 0, padding: 0 },
        }, React.createElement(SessionRow, {
          row,
          current: list.current,
          onOpen: (id) => { void openSession(id); },
          onMenu,
        })))),
      )),
    ),
    menuNode,
  );
}

function isTempSession(sessionSummary) {
  // temp-чат определяется cwd (резолвнутый root — включая кастомный) или
  // локальной меткой (другой браузер/сброс кэша = без метки, это осознанно).
  const state = store.get();
  return isTempCwd(sessionSummary?.cwd, state.tempRootResolved)
    || state.tempMarks[sessionSummary?.id] !== undefined;
}

function localDateToken(timestamp = Date.now()) {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}-${date.getTimezoneOffset()}`;
}

// Серверные настройки → локальный стор. Сервер резолвит %TEMP% и отдаёт
// готовый абсолютный tempRoot (resolvedTempRoot) в значении settings-секции.
// Подписка живёт всё время работы плагина и корректно отписывается при unload;
// переход unavailable → ready обновляет значения безо всякого поллинга.
function settingsBackend(ctx) {
  ctx.inject(['settingsScope'], (scope) => {
    try {
      const settings = scope.settingsScope.bind({ namespace: SETTINGS_NAMESPACE });
      const sync = () => syncFromSettings(settings);
      const off = settings.subscribe?.(sync);
      sync();
      scope.effect(() => () => { off?.(); }, 'chat-organizer: settings sync');
    } catch (error) {
      console.warn('chat-organizer: settings bind failed:', error);
    }
  });
}

function syncFromSettings(settings) {
  try {
    const snapshot = settings.getSnapshot?.();
    if (snapshot?.status !== 'ready') return;
    const tempChat = snapshot.value?.tempChat;
    const sorting = snapshot.value?.sorting;
    if (typeof tempChat?.resolvedTempRoot === 'string' && tempChat.resolvedTempRoot.trim()) {
      store.set({ tempRootResolved: tempChat.resolvedTempRoot });
    }
    if (typeof tempChat?.enabled === 'boolean') {
      store.set({ tempEnabled: tempChat.enabled });
    }
    if (typeof tempChat?.warnOnCreate === 'boolean') {
      store.set({ warnOnCreate: tempChat.warnOnCreate });
    }
    if (typeof sorting?.enabled === 'boolean') {
      store.set({ sortingEnabled: sorting.enabled });
    }
  } catch (error) {
    console.warn('chat-organizer: settings sync failed:', error);
  }
}

function apply(ctx) {
  // 0. Серверные настройки → локальный стор (tempRoot резолвит сервер).
  settingsBackend(ctx);
  // 0.1 Гигиена localStorage на старте: исторический хвост temp-меток от
  // удалённых сессий вычищаем безотносительно открытости UI сортировки.
  pruneStaleState();
  // 1. Один вертикальный контейнер действий в футере. В узком rail каждому
  // действию отведено 36 px; переключатель остаётся смонтированным при
  // выключенном приоритетном браузере.
  ctx.inject(['slots', 'sessions'], (scope) => {
    try {
      const dispose = scope.slots.inject('sidebar.footer.action', () => scope.slots.register({
        name: 'sidebar.footer.action',
        id: 'chat-organizer-actions',
        order: 10,
      }, (owner) => React.createElement(FooterActions, {
        sessions: scope.sessions,
        wide: owner?.wide !== false,
      })));
      scope.effect(() => dispose, 'chat-organizer: footer actions');
    } catch (error) {
      console.warn('chat-organizer: footer actions failed:', error);
    }
  });

  // 2. Команда /temp. available учитывает серверный гейт tempChat.enabled.
  ctx.inject(['commandUi', 'sessions'], (scope) => {
    try {
      scope.effect(() => scope.commandUi.register({
        name: 'temp',
        description: () => 'Создать чат без папки проекта (temp cwd)',
        available: () => store.get().tempEnabled !== false,
        ui: {
          kind: 'action',
          run: () => {
            void createTempChat(scope.sessions);
          },
        },
      }), 'dsh-plugin-chat-organizer: /temp command');
    } catch (error) {
      console.warn('chat-organizer: /temp command failed:', error);
    }
  });

  // 3. Приоритетный браузер. Слот sidebar.workspaces — single: наша регистрация
  // затеняет штатный WorkspaceBrowser, а dispose возвращает его. Поэтому
  // регистрируемся ТОЛЬКО пока включён режим «по приоритету»: выключил —
  // штатный браузер на месте, ошибка нашего кода не влияет на базовый UI.
  ctx.inject(['slots', 'sessions', 'workspaces'], (scope) => {
    try {
      const mountBrowser = () => scope.slots.inject('sidebar.workspaces', () =>
        scope.slots.register({
          name: 'sidebar.workspaces',
          id: 'chat-organizer-browser',
          // Single-слот: same-priority = конфликт хоста («already has a
          // registration at priority 0»). Затеняем штатный WorkspaceBrowser
          // отдельным приоритетом: рендерит наименьший, dispos — возврат штатного.
          priority: -1,
        }, (owner) => {
          try {
            return React.createElement(PriorityBrowser, {
              sessions: scope.sessions,
              workspaces: scope.workspaces,
              wide: owner?.wide !== false,
              expandSidebar: owner?.expandSidebar,
            });
          } catch (error) {
            // Ошибка рендера — не роняем сайдбар целиком.
            console.warn('chat-organizer browser render failed:', error);
            return React.createElement('div', {
              style: { padding: 12, opacity: .7, fontSize: 12 },
            }, 'chat-organizer: не удалось отрисовать список. Выключите сортировку «по приоритету» в Settings → Чаты.');
          }
        }));
      let dispose = undefined;
      const sync = () => {
        const enabled = store.get().priorityOrder && store.get().sortingEnabled !== false;
        if (enabled && dispose === undefined) dispose = mountBrowser();
        if (!enabled && dispose !== undefined) {
          dispose();
          dispose = undefined;
        }
      };
      const unsubscribe = store.subscribe(sync);
      sync();
      scope.effect(() => () => {
        unsubscribe();
        dispose?.();
      }, 'chat-organizer: browser sync');
    } catch (error) {
      console.warn('chat-organizer: workspaces slot failed:', error);
    }
  });

  // 4. Страница Settings → Чаты.
  ctx.inject(['slots', 'settingsScope'], (scope) => {
    try {
      const settings = scope.settingsScope.bind({ namespace: SETTINGS_NAMESPACE });
      const dispose = scope.slots.inject('settings.section', () => scope.slots.register({
        name: 'settings.section',
        id: 'chat-organizer',
        order: 80,
        label: 'Чаты',
      }, () => React.createElement(OrganizerSettings, { settings })));
      scope.effect(() => dispose, 'chat-organizer: settings section');
    } catch (error) {
      console.warn('chat-organizer: settings section failed:', error);
      return;
    }
  });
}

// Settings → Чаты. Локальные (браузерные) prefs — в localStorage через store;
// tempRoot — серверная настройка: черновик редактируется отдельно и
// сохраняется через settings.mutate; фактический резолвнутый путь — превью.
function OrganizerSettings({ settings }) {
  const snapshot = React.useSyncExternalStore(
    (listener) => settings.subscribe(listener),
    () => settings.getSnapshot(),
    () => settings.getSnapshot(),
  );
  const state = useStore();
  const serverValue = snapshot.status === 'ready' ? snapshot.value?.tempChat?.tempRoot : undefined;
  const resolved = snapshot.status === 'ready' ? snapshot.value?.tempChat?.resolvedTempRoot : undefined;
  const serverWarning = snapshot.status === 'ready' && typeof snapshot.value?.tempChat?.warnOnCreate === 'boolean'
    ? snapshot.value.tempChat.warnOnCreate
    : state.warnOnCreate;
  const [draft, setDraft] = React.useState(undefined); // undefined = не редактировали
  const [saveStatus, setSaveStatus] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [warningStatus, setWarningStatus] = React.useState('');
  const [warningBusy, setWarningBusy] = React.useState(false);
  const [draftBaseRoot, setDraftBaseRoot] = React.useState(undefined);
  const [draftConflict, setDraftConflict] = React.useState(false);
  const draftRevision = React.useRef(0);
  const draftValueRef = React.useRef(undefined);
  const draftValue = draft ?? serverValue ?? '';

  const saveTempRoot = async () => {
    if (snapshot.status !== 'ready' || !snapshot.writable || busy) return;
    const submittedRevision = draftRevision.current;
    const submittedDraft = draft;
    const expectedRoot = (submittedDraft ?? '').trim();
    const expectedBaseRoot = draftBaseRoot ?? serverValue ?? '';
    setBusy(true);
    setSaveStatus('Сохранение…');
    try {
      const result = await mutateAndConfirm(
        settings,
        [{ op: 'set', path: ['tempChat', 'tempRoot'], value: expectedRoot }],
        snapshot,
        ['tempChat', 'tempRoot'],
        expectedRoot,
        { guard: { path: ['tempChat', 'tempRoot'], value: expectedBaseRoot } },
      );
      if (!result.ok) {
        if (result.conflict && draftRevision.current !== submittedRevision) {
          setDraftBaseRoot(result.snapshot?.value?.tempChat?.tempRoot ?? expectedBaseRoot);
          setDraftConflict(false);
        } else if (result.conflict) {
          setDraftConflict(true);
        }
        setSaveStatus(result.conflict
          ? 'Конфликт: корень на сервере изменился. Черновик оставлен; проверьте актуальное значение перед повторным сохранением.'
          : 'Не сохранено: сервер не подтвердил новое значение. Черновик оставлен.');
        return;
      }
      const draftSave = finishTempRootDraftSave(
        submittedRevision,
        draftRevision.current,
        draftValueRef.current,
        result.snapshot?.value?.tempChat?.tempRoot,
      );
      draftValueRef.current = draftSave.draft;
      setDraft(draftSave.draft);
      setDraftBaseRoot(draftSave.baseRoot);
      setDraftConflict(false);
      setSaveStatus(draftSave.draft === undefined
        ? 'Сохранено. Новый корень применится к следующим temp-чатам.'
        : 'Предыдущий корень сохранён. Новый черновик оставлен — сохраните его отдельно.');
    } catch (error) {
      setSaveStatus(`Не удалось сохранить: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const saveWarning = async (value) => {
    if (snapshot.status !== 'ready' || !snapshot.writable || warningBusy) return;
    setWarningBusy(true);
    setWarningStatus('Сохранение…');
    try {
      const result = await mutateAndConfirm(
        settings,
        [{ op: 'set', path: ['tempChat', 'warnOnCreate'], value }],
        snapshot,
        ['tempChat', 'warnOnCreate'],
        value,
      );
      if (!result.ok) {
        const latestValue = result.snapshot?.value?.tempChat?.warnOnCreate;
        if (typeof latestValue === 'boolean') store.set({ warnOnCreate: latestValue });
        setWarningStatus(result.conflict
          ? 'Не сохранено: настройка изменилась на сервере.'
          : 'Сервер не подтвердил изменение.');
        return;
      }
      store.set({ warnOnCreate: value });
      setWarningStatus('Сохранено.');
    } catch (error) {
      setWarningStatus(`Не удалось сохранить: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setWarningBusy(false);
    }
  };

  return React.createElement('div', { style: { display: 'grid', gap: 16, maxWidth: 760, paddingBottom: 24 } },
    React.createElement('div', null,
      React.createElement('h2', { style: { marginBottom: 6 } }, 'Чаты (chat-organizer)'),
      React.createElement('p', { style: { margin: 0, opacity: .75 } },
        'Temp-чаты без папки и сортировка по приоритету. Локальные настройки применяются сразу.'),
    ),
    React.createElement('section', { style: { display: 'grid', gap: 12, padding: 16, border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.28))', borderRadius: 12 } },
      React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        React.createElement('input', {
          type: 'checkbox', checked: state.priorityOrder,
          disabled: state.sortingEnabled === false,
          title: state.sortingEnabled === false ? 'disabled из-за sorting.enabled=false на сервере' : undefined,
          onChange: (e) => setPriorityOrder(e.target.checked),
        }),
        'Сортировка «по приоритету» (группы Pinned/High + даты)'),
      React.createElement('div', { style: { display: 'grid', gap: 4 } },
        React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          React.createElement('input', {
            type: 'checkbox', checked: serverWarning,
            disabled: snapshot.status !== 'ready' || !snapshot.writable || warningBusy,
            onChange: (e) => { void saveWarning(e.target.checked); },
          }),
          'Предупреждать о рисках при создании temp-чата'),
        warningStatus && React.createElement('small', {
          role: isErrorStatus(warningStatus) ? 'alert' : 'status',
          'aria-live': isErrorStatus(warningStatus) ? 'assertive' : 'polite',
          'aria-label': warningStatus,
          style: { opacity: .8 },
        }, warningStatus)),
      React.createElement('label', { style: { display: 'grid', gap: 4 } },
        React.createElement('span', null, 'Корень папок для temp-чатов (пусто = системный %TEMP%\\dsh-temp-chats)'),
        React.createElement('input', {
          type: 'text',
          value: draftValue,
          placeholder: 'C:\\Temp\\dsh-chats',
          style: { padding: '8px 10px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))', color: 'inherit', background: 'var(--dsw-alias-bg-base, transparent)' },
          onChange: (e) => {
            draftValueRef.current = e.target.value;
            draftRevision.current += 1;
            if (draft === undefined || draftConflict) setDraftBaseRoot(serverValue ?? '');
            if (draftConflict) {
              setDraftConflict(false);
              setSaveStatus('');
            }
            setDraft(e.target.value);
          },
        }),
      ),
      React.createElement('div', { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
        React.createElement('button', {
          type: 'button',
          disabled: snapshot.status !== 'ready' || !snapshot.writable || busy || draft === undefined,
          onClick: saveTempRoot,
          style: { padding: '8px 14px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))', color: 'inherit', background: 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.08))', cursor: 'pointer', fontWeight: 600 },
        }, 'Сохранить корень'),
        saveStatus && React.createElement('small', {
          role: isErrorStatus(saveStatus) ? 'alert' : 'status',
          'aria-live': isErrorStatus(saveStatus) ? 'assertive' : 'polite',
          'aria-label': saveStatus,
          style: { opacity: .8 },
        }, saveStatus),
      ),
      resolved && React.createElement('small', { style: { opacity: .7, wordBreak: 'break-all' } },
        `Фактический путь сейчас: ${resolved}`),
      snapshot.status !== 'ready' && React.createElement('small', { style: { opacity: .7 } },
        snapshot.status === 'unavailable' ? 'Серверные настройки недоступны для этого подключения.' : 'Загрузка серверных настроек…'),
    ),
  );
}

  exports.apply = apply;
  exports.inject = inject;
  return module.exports;
} });
