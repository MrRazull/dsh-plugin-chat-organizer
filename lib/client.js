// Сгенерировано scripts/build-client.mjs из src/client.js. Не редактируйте вручную.
window.__ModuleLoader__.load({ id: 'dsh-plugin-chat-organizer', factory: (require) => {
  const module = { exports: {} };
  const exports = module.exports;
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
    if (!raw) return { priorities: {}, tempMarks: {}, priorityOrder: false, warnOnCreate: true, tempRoot: '' };
    const parsed = JSON.parse(raw);
    return {
      priorities: isRecord(parsed.priorities) ? parsed.priorities : {},
      tempMarks: isRecord(parsed.tempMarks) ? parsed.tempMarks : {},
      priorityOrder: !!parsed.priorityOrder,
      warnOnCreate: parsed.warnOnCreate !== false,
      tempRoot: typeof parsed.tempRoot === 'string' ? parsed.tempRoot : '',
    };
  } catch {
    return { priorities: {}, tempMarks: {}, priorityOrder: false, warnOnCreate: true, tempRoot: '' };
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function saveLocalState(state) {
  try {
    window.localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    // localStorage может быть недоступен (priv mode) — просто работаем в памяти.
  }
}

// Простой стор поверх localStorage с подписками для React.
function createStore(initial) {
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

const store = createStore(loadLocalState());

function setPriority(sessionId, level) {
  const priorities = { ...store.get().priorities };
  if (level === 'normal') delete priorities[sessionId];
  else priorities[sessionId] = { level, priority: level === 'pinned' ? 2 : 1, updatedAt: Date.now() };
  store.set({ priorities });
}

function markTemp(sessionId, tempPath) {
  const tempMarks = { ...store.get().tempMarks };
  tempMarks[sessionId] = { tempPath, createdAt: Date.now() };
  store.set({ tempMarks });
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

// ---------- Компоненты ----------

function tempDirFor(id, tempRoot) {
  const base = tempRoot && tempRoot.trim()
    ? tempRoot.trim()
    : `${(window.os?.tmpdir?.() ?? '')}`; // вычисляется ниже через rpc-запрос; fallback — план ниже
}

// Создание temp-чата. Сервер сам создаёт директорию cwd (mkdir recursive).
async function createTempChat(sessions, notify) {
  try {
    const id = window.crypto?.randomUUID?.()
      ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    // %TEMP%/dsh-temp-chats/<id>: пустая папка в системном temp —
    // агент работает в песочнице ОС-темпа, ничего пользовательского не трогаем.
    const cwd = [envTempDir(), id].join('/');
    const sessionId = await sessions.create({ cwd });
    markTemp(sessionId, cwd);
    sessions.open(sessionId);
    if (notify) notify('info', 'Создан temp-чат без папки проекта. Рабочая директория — временная папка; файлы в ней могут очиститься системой.');
    return sessionId;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (notify) notify('error', `Не удалось создать temp-чат: ${message}`);
    return undefined;
  }
}

function envTempDir() {
  // tempRoot сюда кладёт settingsBackend: сервер уже подставил os.tmpdir()
  // для пустого значения. Fallback '%TEMP%/dsh-temp-chats' работает только
  // если сервер меж тем научился резолвить %-переменные; на практике
  // settings-подписка успевает раньше первого клика по кнопке.
  const configured = store.get().tempRoot;
  if (configured && configured.trim()) return configured.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  return '%TEMP%/dsh-temp-chats';
}

function TempChatButton({ sessions }) {
  const [pending, setPending] = React.useState(false);
  return React.createElement('button', {
    type: 'button',
    title: 'Новый чат без папки проекта (temp)',
    disabled: pending,
    style: {
      padding: '6px 12px',
      borderRadius: 8,
      border: '1px solid var(--dsw-border, rgba(127,127,127,.35))',
      color: 'inherit',
      background: 'var(--dsw-surface, rgba(127,127,127,.08))',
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
  }, pending ? 'Создаю…' : '+ Temp-чат');
}

// Контекстное меню приоритета — маленький абсолютный popup.
function PriorityMenu({ sessionId, current, onPick, onClose, pos }) {
  const ref = React.useRef(null);
  React.useEffect(() => {
    const onDoc = (event) => {
      if (ref.current && !ref.current.contains(event.target)) onPick(undefined);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);
  const items = [['pinned', '📌 Pinned'], ['high', '⬆ High'], ['normal', 'Обычный']];
  return React.createElement('div', {
    ref,
    style: {
      position: 'fixed',
      left: pos?.x ?? 100,
      top: pos?.y ?? 100,
      zIndex: 1000,
      display: 'grid',
      background: 'var(--dsw-alias-button-elevated-fill, #fff)',
      color: 'var(--dsw-alias-label-primary, inherit)',
      border: '1px solid var(--dsw-border, rgba(127,127,127,.35))',
      borderRadius: 10,
      padding: 4,
      gap: 2,
      minWidth: 160,
      boxShadow: '0 4px 16px rgba(0,0,0,.2)',
    },
  }, items.map(([level, label]) => React.createElement('button', {
    key: level,
    type: 'button',
    onClick: () => onPick(level),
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
  }, label)));
}

// Строка чата в приоритетном браузере.
function SessionRow({ row, current, onOpen, onMenu }) {
  const selected = row.id === current;
  return React.createElement('div', {
    role: 'treeitem',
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
    title: row.title || row.id,
  },
    React.createElement('span', { style: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 14 } },
      row.priority === 'pinned' ? '📌 ' : row.priority === 'high' ? '⬆ ' : '',
      row.isTemp ? '🌡 ' : '',
      row.title || (row.blank ? 'Новый чат' : row.id)),
  );
}

// Наш браузер поверх sessions.list (режим «по приоритету»).
function PriorityBrowser({ sessions, workspaces }) {
  const state = useStore();
  const list = useSessions(sessions);
  const [menu, setMenu] = React.useState(null); // { row, x, y }

  const groups = React.useMemo(() => {
    const snapshot = list;
    const archived = new Set(workspaces?.list?.getSnapshot?.()?.archivedSessionIds ?? []);
    const rows = Object.values(snapshot.byId ?? {})
      .filter((s) => !archived.has(s.id) && !s.parentId)
      .map((s) => ({
        id: s.id,
        title: s.title ?? s.displayTitle ?? '',
        updatedAt: s.updatedAt ?? 0,
        running: !!s.running,
        blank: !!s.blank,
        completed: !!s.completed,
        isTemp: isTempSession(s),
      }));
    return buildPriorityGroupsClient(rows, state.priorities);
  }, [list, state.priorities]);

  return React.createElement('div', { style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, padding: '0 8px' } },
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
        title: 'Выключите, чтобы вернуть обычный список чатов DSH',
        onChange: (event) => store.set({ priorityOrder: event.target.checked }),
      }),
      'Сортировка «по приоритету»'),
    groups.length === 0 && React.createElement('div', {
      style: { padding: '16px 12px', fontSize: 13, opacity: .7 },
    }, 'Нет чатов для отображения.'),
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
      onClose: () => setMenu(null),
      onPick: (level) => {
        if (level !== undefined) setPriority(menu.row.id, level);
        setMenu(null);
      },
      pos: { x: menu.x, y: menu.y },
    }),
  );
}

function isTempSession(sessionSummary) {
  const cwd = sessionSummary?.cwd ?? store.get().tempMarks[sessionSummary?.id]?.tempPath;
  return cwd !== undefined && String(cwd).replace(/\\/g, '/').toLowerCase().includes('/dsh-temp-chats/')
    || store.get().tempMarks[sessionSummary?.id] !== undefined;
}

function buildPriorityGroupsClient(rows, priorities) {
  // Дублируем логику purity.buildPriorityGroups, но без импорта (клиентский
  // бандл — единый файл). См. src/purity.js: формулы совпадают.
  const PRIORITY_LEVELS = { pinned: 2, high: 1, normal: 0 };
  const nowMs = Date.now();
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  const todayStart = d.getTime();
  const yesterdayStart = todayStart - 86400000;
  const weekStart = todayStart - ((d.getDay() + 6) % 7) * 86400000;
  const out = [];
  for (const priority of ['pinned', 'high', 'normal']) {
    const withPriority = rows.map((row) => {
      const entry = priorities[row.id];
      const level = entry?.level ?? (entry && typeof entry.priority === 'number' ? (entry.priority === 2 ? 'pinned' : entry.priority === 1 ? 'high' : 'normal') : 'normal');
      return { ...row, priority: PRIORITY_LEVELS[level] !== undefined ? level : 'normal' };
    }).filter((row) => row.priority === priority);
    if (withPriority.length === 0) continue;
    const byDate = { today: [], yesterday: [], week: [], earlier: [] };
    for (const row of withPriority) {
      const t = Number.isFinite(row.updatedAt) ? row.updatedAt : 0;
      const bucket = t >= todayStart ? 'today' : t >= yesterdayStart ? 'yesterday' : t >= weekStart ? 'week' : 'earlier';
      byDate[bucket].push(row);
    }
    const LABELS = { today: 'Сегодня', yesterday: 'Вчера', week: 'На этой неделе', earlier: 'Ранее' };
    const TAGS = { pinned: 'Рinned', high: 'High', normal: '' };
    for (const dateKey of ['today', 'yesterday', 'week', 'earlier']) {
      const list2 = byDate[dateKey];
      if (!list2.length) continue;
      list2.sort((a, b) => (b.updatedAt - a.updatedAt) || (a.id < b.id ? -1 : 1));
      out.push({
        key: `${priority}:${dateKey}`,
        priority,
        dateKey,
        label: priority === 'normal' ? LABELS[dateKey] : `${LABELS[dateKey]} · ${priority === 'pinned' ? 'Pinned' : 'High'}`,
        sessions: list2,
      });
    }
  }
  return out;
}

// Серверные настройки → локальный стор. Сервер резолвит %TEMP% и отдаёт
// готовый абсолютный tempRoot в значении settings-секции.
function settingsBackend(ctx) {
  ctx.inject(['settingsScope'], (scope) => {
    try {
      const settings = scope.settingsScope.bind({ namespace: SETTINGS_NAMESPACE });
      settings.subscribe?.(() => syncFromSettings(settings));
      // Если subscribe unavailable — тянем разово при старте.
      syncFromSettings(settings);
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
    if (typeof tempChat?.resolvedTempRoot === 'string' && tempChat.resolvedTempRoot.trim()) {
      store.set({ tempRoot: tempChat.resolvedTempRoot });
    }
    if (typeof tempChat?.enabled === 'boolean') {
      store.set({ tempEnabled: tempChat.enabled });
    }
  } catch (error) {
    console.warn('chat-organizer: settings sync failed:', error);
  }
}

function apply(ctx) {
  // 0. Серверные настройки → локальный стор (tempRoot резолвит сервер).
  settingsBackend(ctx);
  // 1. Кнопка «+ Temp-чат» в подвале сайдбара.
  ctx.inject(['slots', 'sessions'], (scope) => {
    try {
      scope.slots.inject('sidebar.footer.action', () => scope.slots.register({
        name: 'sidebar.footer.action',
        id: 'chat-organizer-temp',
        order: 10,
      }, () => React.createElement(TempChatButton, { sessions: scope.sessions })));
    } catch (error) {
      console.warn('chat-organizer: footer button failed:', error);
    }
  });

  // 2. Команда /temp.
  ctx.inject(['commandUi', 'sessions'], (scope) => {
    try {
      scope.effect(() => scope.commandUi.register({
        name: 'temp',
        description: () => 'Создать чат без папки проекта (temp cwd)',
        available: () => true,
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
        const enabled = store.get().priorityOrder;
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
      scope.slots.inject('settings.section', () => scope.slots.register({
        name: 'settings.section',
        id: 'chat-organizer',
        order: 80,
        label: 'Чаты',
      }, () => React.createElement(OrganizerSettings, { settings })));
    } catch (error) {
      console.warn('chat-organizer: settings section failed:', error);
      return;
    }
  });
}

// Ниже браузер всегда сверху содержит компактный переключатель режима,
// чтобы включить/выключить приоритетную сортировку в один клик прямо в сайдбаре.

function OrganizerSettings({ settings }) {
  const snapshot = React.useSyncExternalStore(
    (listener) => settings.subscribe(listener),
    () => settings.getSnapshot(),
    () => settings.getSnapshot(),
  );
  const state = useStore();

  const change = (path, value) => {
    if (path === 'priorityOrder') store.set({ priorityOrder: value });
    if (path === 'warnOnCreate') store.set({ warnOnCreate: value });
    if (path === 'tempRoot') store.set({ tempRoot: value });
  };

  return React.createElement('div', { style: { display: 'grid', gap: 16, maxWidth: 760, paddingBottom: 24 } },
    React.createElement('div', null,
      React.createElement('h2', { style: { marginBottom: 6 } }, 'Чаты (chat-organizer)'),
      React.createElement('p', { style: { margin: 0, opacity: .75 } },
        'Temp-чаты без папки и сортировка по приоритету. Изменения применяются без перезапуска.'),
    ),
    React.createElement('section', { style: { display: 'grid', gap: 12, padding: 16, border: '1px solid var(--dsw-border, rgba(127,127,127,.28))', borderRadius: 12 } },
      React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        React.createElement('input', { type: 'checkbox', checked: state.priorityOrder, onChange: (e) => change('priorityOrder', e.target.checked) }),
        'Сортировка «по приоритету» (группы Pinned/High + даты)'),
      React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        React.createElement('input', { type: 'checkbox', checked: state.warnOnCreate, onChange: (e) => change('warnOnCreate', e.target.checked) }),
        'Предупреждать о рисках при создании temp-чата'),
      React.createElement('label', { style: { display: 'grid', gap: 4 } },
        React.createElement('span', null, 'Корень папок для temp-чатов (пусто = %TEMP%\\dsh-temp-chats)'),
        React.createElement('input', {
          type: 'text',
          value: state.tempRoot,
          placeholder: 'C:\\Temp\\dsh-chats',
          style: { padding: '8px 10px', borderRadius: 8, border: '1px solid var(--dsw-border, rgba(127,127,127,.35))', color: 'inherit', background: 'var(--dsw-input-background, transparent)' },
          onChange: (e) => change('tempRoot', e.target.value),
        }),
      ),
      snapshot.status !== 'ready' && React.createElement('small', { style: { opacity: .7 } },
        snapshot.status === 'unavailable' ? 'Серверные настройки недоступны для этого подключения.' : 'Загрузка серверных настроек…'),
    ),
  );
}

  exports.apply = apply;
  exports.inject = inject;
  return module.exports;
} });
