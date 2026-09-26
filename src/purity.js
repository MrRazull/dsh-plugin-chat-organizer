// Чистые функции группировки и сортировки. Без React и ctx — тестируются node --test.
// Инлайнятся в клиентский бандл (scripts/build-client.mjs) — единая реализация.

export const PRIORITY_LEVELS = { pinned: 2, high: 1, normal: 0 };
const PRIORITY_ORDER_LIST = ['pinned', 'high', 'normal'];

// Группы дат: bounds — границы дня в мс (для подстановки в тестах).
export function dateBucketOf(updatedAt, now = Date.now(), bounds = dayBounds(now)) {
  const t = typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : 0;
  if (t >= bounds.todayStart) return 'today';
  if (t >= bounds.yesterdayStart) return 'yesterday';
  if (t >= bounds.weekStart) return 'week';
  return 'earlier';
}

export function dayBounds(now = Date.now()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const todayStart = d.getTime();
  const yesterdayStart = todayStart - 86400000;
  // Понедельник текущей недели.
  const dow = (d.getDay() + 6) % 7;
  const weekStart = todayStart - dow * 86400000;
  return { todayStart, yesterdayStart, weekStart };
}

export const DATE_GROUP_LABELS = {
  today: 'Сегодня',
  yesterday: 'Вчера',
  week: 'На этой неделе',
  earlier: 'Ранее',
};

export function priorityOf(sessionId, priorities) {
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
export function buildPriorityGroups(sessions, priorities, now = Date.now()) {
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
export function isTempCwd(cwd, resolvedRoot) {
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
export function validAbsoluteTempRoot(configured, fallbackRoot) {
  if (typeof configured !== 'string') return fallbackRoot;
  const trimmed = configured.trim();
  if (!trimmed || trimmed.includes('%')) return fallbackRoot;
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\')) return trimmed;
  return fallbackRoot;
}
