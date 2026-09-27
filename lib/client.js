// Сгенерировано scripts/build-client.mjs из src/purity.js + src/client.js.
// Не редактируйте вручную.
window.__ModuleLoader__.load({ id: 'dsh-plugin-chat-organizer', factory: (require) => {
  const module = { exports: {} };
  const exports = module.exports;
// Чистые функции группировки и сортировки. Без React и ctx — тестируются node --test.
// Инлайнятся в клиентский бандл (scripts/build-client.mjs) — единая реализация.

const PRIORITY_LEVELS = { pinned: 2, high: 1, normal: 0 };
const PRIORITY_ORDER_LIST = ['pinned', 'high', 'normal'];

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
  const yesterdayStart = todayStart - 86400000;
  // Понедельник текущей недели.
  const dow = (d.getDay() + 6) % 7;
  const weekStart = todayStart - dow * 86400000;
  return { todayStart, yesterdayStart, weekStart };
}

const DATE_GROUP_LABELS = {
  today: 'Сегодня',
  yesterday: 'Вчера',
  week: 'На этой неделе',
  earlier: 'Ранее',
};

function priorityOf(sessionId, priorities) {
  const entry = priorities?.[sessionId];
  if (!entry || typeof entry !== 'object') return 'normal';
  if (typeof entry.level === 'string') {
    return PRIORITY_LEVELS[entry.level] !== undefined ? entry.level : 'normal';
  }
  // Обратная совместимость со старым форматом {priority: number}.
  if (typeof entry.priority === 'number') {
    const match = Object.entries(PRIORITY_LEVELS).find(([, value]) => value === entry.priority);
    return match?.[0] ?? 'normal';
  }
  return 'normal';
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

// Детектор temp-чата: cwd под дефолтным корнем (/dsh-temp-chats/) или под
// кастомным resolvedRoot (который сервер резолвит и отдаёт клиенту).
function isTempCwd(cwd, resolvedRoot) {
  if (typeof cwd !== 'string' || !cwd) return false;
  const normalized = cwd.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
  // Дефолтный корень — <os.tmpdir()>/dsh-temp-chats; путь системного tmp
  // заранее неизвестен, поэтому детектим собственный сегмент папки.
  if (/(^|\/)dsh-temp-chats(\/|$)/.test(normalized)) return true;
  const root = typeof resolvedRoot === 'string' && resolvedRoot.trim()
    ? resolvedRoot.trim().replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '')
    : '';
  if (!root) return false;
  return normalized === root || normalized.startsWith(`${root}/`);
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
      priorities: isRecord(parsed.priorities) ? parsed.priorities : {},
      tempMarks: isRecord(parsed.tempMarks) ? parsed.tempMarks : {},
      priorityOrder: !!parsed.priorityOrder,
      warnOnCreate: parsed.warnOnCreate !== false,
      // tempRootResolved НЕ восстанавливаем из localStorage: устаревший
      // сохранённый корень может создать temp-чат в давно сменённой папке,
      // если серверная секция недоступна. Значение живёт только в памяти,
      // после перезагрузки ждём свежего синка от сервера.
      tempRootResolved: '',
      // Гейты из серверной секции (tempChat.enabled / sorting.enabled).
      tempEnabled: parsed.tempEnabled !== false,
      sortingEnabled: parsed.sortingEnabled !== false,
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

function saveLocalState(state) {
  // tempRootResolved — volatile: в localStorage не пишем (устаревший корень
  // после перезагрузки не должен никуда утекать), живёт только в памяти.
  const { tempRootResolved: _omit, ...persisted } = state;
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
  const priorities = { ...store.get().priorities };
  if (level === 'normal') delete priorities[sessionId];
  else priorities[sessionId] = { level, priority: level === 'pinned' ? 2 : 1, updatedAt: Date.now() };
  store.set({ priorities });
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
  if (resolved && resolved.trim()) return resolved.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  return undefined; // settings ещё не пришли — создать temp-чат честно нельзя
}

function markTemp(sessionId, tempPath) {
  const tempMarks = { ...store.get().tempMarks };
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
  const marks = {};
  let changed = false;
  for (const [id, mark] of Object.entries(state.tempMarks)) {
    if ((mark.createdAt ?? 0) >= cutoff) marks[id] = mark;
    else changed = true;
  }
  if (changed) store.set({ tempMarks: marks });
}

function TempChatButton({ sessions }) {
  const [pending, setPending] = React.useState(false);
  const status = useStatus();
  const state = useStore();
  if (state.tempEnabled === false) return null;
  // Последнее сообщение temp-чата видно рядом с кнопкой (не только в консоли).
  const recentStatus = status.text
    ? React.createElement('span', {
      role: 'status',
      'aria-live': 'polite',
      style: {
        fontSize: 11, opacity: .85, maxWidth: 230,
        display: 'flex', alignItems: 'center', gap: 4, minWidth: 0,
      },
    },
      React.createElement('span', {
        style: {
          flex: '1 1 auto', minWidth: 0,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        },
        title: status.text,
      }, status.text),
      React.createElement('button', {
        type: 'button',
        title: 'Скрыть сообщение',
        onClick: () => statusStore.set({ text: '', at: Date.now() }),
        style: {
          border: 'none', background: 'transparent', color: 'inherit',
          cursor: 'pointer', padding: '4px 6px', fontSize: 12, lineHeight: 1,
          flex: '0 0 auto', borderRadius: 6,
        },
      }, '✕'),
    )
    : null;
  return React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
    React.createElement('button', {
      type: 'button',
      title: 'Новый чат без папки проекта (temp cwd)',
      disabled: pending,
      style: {
        padding: '6px 12px',
        borderRadius: 8,
        border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))',
        color: 'inherit',
        background: 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.08))',
        cursor: pending ? 'wait' : 'pointer',
        whiteSpace: 'nowrap',
      },
      onClick: async () => {
        setPending(true);
        try {
          await createTempChat(sessions);
        } finally {
          setPending(false);
        }
      },
    }, pending ? 'Создаю…' : '+ Temp-чат'),
    recentStatus,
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
      React.createElement('small', { style: { opacity: .7 } }, menuError || 'Enter — сохранить'),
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
  const titleParts = [
    row.title || (row.blank ? 'Новый чат' : row.id),
    row.isTemp ? '· temp-чат (временная папка)' : '',
    '· правый клик — приоритет и действия',
  ].filter(Boolean).join(' ');
  return React.createElement('div', {
    role: 'treeitem',
    'aria-selected': selected || undefined,
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 6,
      padding: '0 8px',
      height: 32,
      cursor: 'pointer',
      userSelect: 'none',
      borderRadius: 8,
      background: selected ? 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.15))' : 'transparent',
    },
    onClick: () => onOpen(row.id),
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

// Наш браузер поверх sessions.list (режим «по приоритету»).
function PriorityBrowser({ sessions, workspaces }) {
  const state = useStore();
  const list = useSessions(sessions);
  const wsSnapshot = useWorkspaces(workspaces); // архивация отражается live
  const [menu, setMenu] = React.useState(null); // { row, x, y }
  const [query, setQuery] = React.useState('');

  // Гигиена tempMarks: держим только метки живых сессий + 7 дней запаса,
  // чтобы localStorage не рос бесконечно и квота не умирала молча.
  React.useEffect(() => {
    const marks = store.get().tempMarks;
    const cutoff = Date.now() - 7 * 86400000;
    const alive = new Set(Object.keys(list.byId ?? {}));
    const next = {};
    let changed = false;
    for (const [id, mark] of Object.entries(marks)) {
      if (alive.has(id) || (mark.createdAt ?? 0) >= cutoff) next[id] = mark;
      else changed = true;
    }
    if (changed) store.set({ tempMarks: next });
    // Гигиена priorities по тому же правилу: приоритет удалённой сессии
    // живёт 30 дней (дольше, чем temp-метка — приоритет «дороже»), потом
    // вычищается, чтобы словарь не рос вечно.
    const pcutoff = Date.now() - 30 * 86400000;
    const priorities = store.get().priorities;
    const pnext = {};
    let pchanged = false;
    for (const [id, p] of Object.entries(priorities)) {
      if (alive.has(id) || (p.updatedAt ?? 0) >= pcutoff) pnext[id] = p;
      else pchanged = true;
    }
    if (pchanged) store.set({ priorities: pnext });
  }, [list]);

  const groups = React.useMemo(() => {
    const archived = new Set(wsSnapshot?.archivedSessionIds ?? []);
    const q = query.trim().toLowerCase();
    const rows = Object.values(list.byId ?? {})
      // blank-сессии не показываем (как штатный список), кроме текущей.
      .filter((s) => !archived.has(s.id) && !s.parentId && (!s.blank || s.id === list.current))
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
    return buildPriorityGroups(rows, state.priorities);
  }, [list, wsSnapshot, state.priorities, state.tempMarks, state.tempRootResolved, query]);

  // Действия контекстного меню — те же API, что у штатного браузера.
  const runMenuAction = async (kind, payload) => {
    const target = menu?.row;
    if (!target) return;
    // Снапшот может быть устаревшим (сессию архивировали/удалили из другой
    // вкладки или снаружи) — валидируем против свежего list.byId.
    if (!list.byId?.[target.id]) {
      setMenu(null);
      publishStatus('Чат больше не найден — список обновлён.');
      return;
    }
    try {
      if (kind === 'archive') {
        await workspaces.archiveSession(target.id);
      } else if (kind === 'rename') {
        const targetSession = sessions.binding(target.id)?.session;
        if (typeof targetSession?.rename !== 'function') {
          publishStatus('Переименование недоступно: сессия не найдена или API отсутствует.');
          return;
        }
        // rename хоста не бросает при ошибке — возвращает {ok:false, error}.
        const result = await targetSession.rename(payload);
        if (result && result.ok === false) {
          publishStatus(`Переименование не удалось: ${result.error?.message ?? 'отклонено хостом'}`);
        }
      } else if (kind === 'fork') {
        const childId = await sessions.fork({ sessionId: target.id, increaseTitle: true });
        if (childId) {
          try { await sessions.open(childId); } catch { /* список обновится подпиской */ }
        }
      }
    } catch (error) {
      console.warn('chat-organizer action failed:', kind, error);
      publishStatus(`Действие «${kind}» не удалось: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return React.createElement('div', { role: 'tree', 'aria-label': 'Чаты по приоритету', style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, padding: '0 8px' } },
    // Компактный переключатель над списком: выключение возвращает штатный браузер.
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
    // Локальный фильтр по названию (паритет со штатным поиском по названиям).
    React.createElement('input', {
      type: 'search',
      placeholder: 'Фильтр по названию…',
      value: query,
      onChange: (event) => setQuery(event.target.value),
      style: {
        margin: '4px 4px 8px', padding: '5px 10px', borderRadius: 8, fontSize: 12,
        border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))',
        color: 'inherit', background: 'var(--dsw-alias-bg-base, transparent)',
      },
    }),
    groups.length === 0 && React.createElement('div', {
      style: { padding: '16px 12px', fontSize: 13, opacity: .7 },
    }, query ? `Ничего не найдено по фильтру «${query}».` : 'Нет чатов для отображения.'),
    groups.map((group) => React.createElement('section', { key: group.key },
      React.createElement('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: 4, height: 30,
          color: 'var(--dsw-alias-label-tertiary, gray)', fontSize: 12, padding: '0 4px',
        },
      }, group.label),
      group.sessions.map((row) => React.createElement(SessionRow, {
        key: row.id,
        row,
        current: list.current,
        onOpen: (id) => sessions.open(id),
        onMenu: (event, r) => setMenu({ row: r, x: event.clientX, y: event.clientY }),
      })),
    )),
    menu && React.createElement(PriorityMenu, {
      sessionId: menu.row.id,
      current: menu.row.priority,
      title: menu.row.title,
      onClose: () => setMenu(null),
      onPick: (level) => {
        if (!list.byId?.[menu.row.id]) { setMenu(null); return; }
        if (level !== undefined) setPriority(menu.row.id, level);
      },
      onAction: (kind, payload) => {
        void runMenuAction(kind, payload);
      },
      pos: { x: menu.x, y: menu.y },
    }),
  );
}

function isTempSession(sessionSummary) {
  // temp-чат определяется cwd (резолвнутый root — включая кастомный) или
  // локальной меткой (другой браузер/сброс кэша = без метки, это осознанно).
  const state = store.get();
  return isTempCwd(sessionSummary?.cwd, state.tempRootResolved)
    || state.tempMarks[sessionSummary?.id] !== undefined;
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
  // 1. Кнопка «+ Temp-чат» в подвале сайдбара.
  ctx.inject(['slots', 'sessions'], (scope) => {
    try {
      // dispose от slots.inject обязаны сниматься через effect: при повторном
      // вызове inject-колбэка (fiber restart) старая регистрация должна уйти,
      // иначе кнопка задвоится.
      const dispose = scope.slots.inject('sidebar.footer.action', () => scope.slots.register({
        name: 'sidebar.footer.action',
        id: 'chat-organizer-temp',
        order: 10,
      }, () => React.createElement(TempChatButton, { sessions: scope.sessions })));
      scope.effect(() => dispose, 'chat-organizer: footer button');
    } catch (error) {
      console.warn('chat-organizer: footer button failed:', error);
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
        }, () => {
          try {
            return React.createElement(PriorityBrowser, {
              sessions: scope.sessions,
              workspaces: scope.workspaces,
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
  const [draft, setDraft] = React.useState(undefined); // undefined = не редактировали
  const [saveStatus, setSaveStatus] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const draftValue = draft ?? serverValue ?? '';

  const saveTempRoot = async () => {
    if (snapshot.status !== 'ready' || !snapshot.writable || busy) return;
    setBusy(true);
    setSaveStatus('Сохранение…');
    try {
      await settings.mutate([{ op: 'set', path: ['tempChat', 'tempRoot'], value: draftValue.trim() }], snapshot.revision);
      setDraft(undefined);
      setSaveStatus('Сохранено. Новый корень применится к следующим temp-чатам.');
    } catch (error) {
      setSaveStatus(`Не удалось сохранить: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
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
          onChange: (e) => store.set({ priorityOrder: e.target.checked }),
        }),
        'Сортировка «по приоритету» (группы Pinned/High + даты)'),
      React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        React.createElement('input', { type: 'checkbox', checked: state.warnOnCreate, onChange: (e) => store.set({ warnOnCreate: e.target.checked }) }),
        'Предупреждать о рисках при создании temp-чата'),
      React.createElement('label', { style: { display: 'grid', gap: 4 } },
        React.createElement('span', null, 'Корень папок для temp-чатов (пусто = системный %TEMP%\\dsh-temp-chats)'),
        React.createElement('input', {
          type: 'text',
          value: draftValue,
          placeholder: 'C:\\Temp\\dsh-chats',
          style: { padding: '8px 10px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))', color: 'inherit', background: 'var(--dsw-alias-bg-base, transparent)' },
          onChange: (e) => setDraft(e.target.value),
        }),
      ),
      React.createElement('div', { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
        React.createElement('button', {
          type: 'button',
          disabled: snapshot.status !== 'ready' || !snapshot.writable || busy || draft === undefined,
          onClick: saveTempRoot,
          style: { padding: '8px 14px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))', color: 'inherit', background: 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.08))', cursor: 'pointer', fontWeight: 600 },
        }, 'Сохранить корень'),
        saveStatus && React.createElement('small', { style: { opacity: .8 } }, saveStatus),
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
