// Чистые функции группировки и сортировки. Без React и ctx — тестируются node --test.
// Инлайнятся в клиентский бандл (scripts/build-client.mjs) — единая реализация.

export const PRIORITY_LEVELS = { pinned: 2, high: 1, normal: 0 };
const PRIORITY_ORDER_LIST = ['pinned', 'high', 'normal'];
const settingsMutationQueues = new WeakMap();

// SettingsScopeController.mutate() resolves even when Host refuses a write:
// the controller reloads the latest view and settles without throwing. Verify
// the committed value from that view before a caller clears its draft.
export async function mutateAndConfirm(settings, ops, before, valuePath, expectedValue, { guard } = {}) {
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
export function finishTempRootDraftSave(submittedRevision, currentRevision, currentDraft, latestRoot) {
  return submittedRevision === currentRevision
    ? { draft: undefined, baseRoot: undefined }
    : { draft: currentDraft, baseRoot: latestRoot };
}

// A pending/error list snapshot is not proof that old session ids are dead.
// Prune metadata only after the host has delivered an authoritative ready list.
export function pruneSessionMetadata(state, list, now = Date.now()) {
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

export const DATE_GROUP_LABELS = {
  today: 'Сегодня',
  yesterday: 'Вчера',
  week: 'На этой неделе',
  earlier: 'Ранее',
};

export function emptyPriorityListMessage(phase, query) {
  if (phase === 'pending') {
    return 'Список чатов ещё не загружен. Если он не появится, обновите страницу.';
  }
  const normalizedQuery = typeof query === 'string' ? query.trim() : '';
  return normalizedQuery
    ? `Ничего не найдено по фильтру «${normalizedQuery}».`
    : 'Нет чатов для отображения.';
}

export function priorityOf(sessionId, priorities) {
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
export function filterVisibleSessions(sessions, archivedSessionIds = [], currentId) {
  const archived = new Set(archivedSessionIds ?? []);
  return sessions.filter((session) => session.origin !== 'subagent'
    && !archived.has(session.id)
    && (!session.blank || session.id === currentId));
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

// Детектор temp-чата: exact server-resolved root после загрузки настроек;
// folder-name fallback только пока server root ещё неизвестен.
export function isTempCwd(cwd, resolvedRoot, platform) {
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
export function validAbsoluteTempRoot(configured, fallbackRoot) {
  if (typeof configured !== 'string') return fallbackRoot;
  const trimmed = configured.trim();
  if (!trimmed || trimmed.includes('%')) return fallbackRoot;
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\')) return trimmed;
  return fallbackRoot;
}
