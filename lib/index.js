import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import z from '@deepseek-ai/schemastery';

export const name = 'dsh-plugin-chat-organizer';
export const SETTINGS_NAMESPACE = 'dsh-chat-organizer';

// Схема конфигурации: значения по умолчанию + валидация пользовательских
// значений из cordis.patch.yml и страницы Settings.
const TempChatConfig = z.object({
  enabled: z.boolean().default(true),
  tempRoot: z.string().default(''),
  warnOnCreate: z.boolean().default(true),
  cleanupDays: z.number().min(0).default(30),
});

const SortingConfig = z.object({
  enabled: z.boolean().default(true),
  priorityOrder: z.boolean().default(false),
});

export const Config = z.object({
  tempChat: TempChatConfig,
  sorting: SortingConfig,
});

const DEFAULTS = {
  tempChat: {
    enabled: true,
    tempRoot: '',
    warnOnCreate: true,
    cleanupDays: 30,
  },
  sorting: {
    enabled: true,
    priorityOrder: false,
  },
};

const PRIORITIES = {
  pinned: 2,
  high: 1,
  normal: 0,
};

function storagePath(ctx) {
  // Точки расширения окружения нет в публичном API у всех версий, поэтому
  // используем dshHomePath через динамический import при наличии пакета,
  // иначе ~/.dsh/plugins/dsh-plugin-chat-organizer/state.json.
  return path.join(
    process.env.DSH_HOME ?? path.join(osHome(), '.dsh'),
    'plugins',
    'dsh-plugin-chat-organizer',
    'state.json',
  );
  function osHome() {
    return process.env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] ?? tmpdir();
  }
}

// Отказоустойчивое чтение своего состояния: любой сбой или битый файл
// приводит к пустому состоянию, а не к падению DSH.
async function loadState(file) {
  try {
    const raw = await readFile(file, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object') return emptyState();
    return {
      priorities: sanitizeMap(parsed.priorities, isPriority),
      tempMarks: sanitizeMap(parsed.tempMarks, () => true),
    };
  } catch {
    return emptyState();
  }
}

function emptyState() {
  return { priorities: {}, tempMarks: {} };
}

function sanitizeMap(value, isValid) {
  if (value === null || typeof value !== 'object') return {};
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof key === 'string' && key && entry && typeof entry === 'object' && isValid(entry)) {
      out[key] = entry;
    }
  }
  return out;
}

function isPriority(entry) {
  return Object.values(PRIORITIES).includes(entry.priority);
}

async function saveState(file, state) {
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
  await rename(tmp, file);
}

export class ChatOrganizerStore {
  constructor(ctx) {
    this.ctx = ctx;
    this.file = storagePath();
    this.state = emptyState();
    this.ready = this.init();
  }

  async init() {
    this.state = await loadState(this.file);
    return this.state;
  }

  // Гарантирует, что store готов к использованию, не роняя вызывающего кода.
  async settled() {
    try {
      return await this.ready;
    } catch {
      return this.state;
    }
  }

  async getPriority(sessionId) {
    await this.settled();
    const entry = this.state.priorities[sessionId];
    return entry?.priority ?? PRIORITIES.normal;
  }

  async listPriorities() {
    await this.settled();
    return { ...this.state.priorities };
  }

  async setPriority(sessionId, priority) {
    if (typeof sessionId !== 'string' || !sessionId) throw new TypeError('sessionId required');
    if (!Object.prototype.hasOwnProperty.call(PRIORITIES, priority)) {
      throw new TypeError(`unknown priority: ${String(priority)}`);
    }
    await this.settled();
    this.state.priorities[sessionId] = {
      priority: PRIORITIES[priority],
      level: priority,
      updatedAt: Date.now(),
    };
    await saveState(this.file, this.state);
    return this.state.priorities[sessionId];
  }

  async clearPriority(sessionId) {
    await this.settled();
    if (this.state.priorities[sessionId] !== undefined) {
      delete this.state.priorities[sessionId];
      await saveState(this.file, this.state);
    }
  }

  async markTemp(sessionId, tempPath) {
    await this.settled();
    this.state.tempMarks[sessionId] = {
      tempPath: String(tempPath),
      createdAt: Date.now(),
    };
    await saveState(this.file, this.state);
  }

  async unmarkTemp(sessionId) {
    await this.settled();
    if (this.state.tempMarks[sessionId] !== undefined) {
      delete this.state.tempMarks[sessionId];
      await saveState(this.file, this.state);
    }
  }

  async listTempMarks() {
    await this.settled();
    return { ...this.state.tempMarks };
  }

  // Автоочистка собственных метаданных (не файлов в temp): записи старше
  // cutoffDays удаляются, файлы остаёт ОС/пользователю.
  async cleanupTempMarks(cutoffDays) {
    await this.settled();
    if (!Number.isFinite(cutoffDays) || cutoffDays <= 0) return 0;
    const cutoff = Date.now() - cutoffDays * 24 * 60 * 60 * 1000;
    let removed = 0;
    for (const [id, entry] of Object.entries(this.state.tempMarks)) {
      if ((entry.createdAt ?? 0) < cutoff) {
        delete this.state.tempMarks[id];
        removed += 1;
      }
    }
    if (removed > 0) await saveState(this.file, this.state);
    return removed;
  }
}

export function resolveTempRoot(configured) {
  if (typeof configured === 'string' && configured.trim()) {
    return path.resolve(configured.trim());
  }
  return path.join(tmpdir(), 'dsh-temp-chats');
}

export function apply(ctx, rawConfig = {}) {
  const config = mergeDefaults(rawConfig);
  // tempRoot хранится «как введён», но наружу (settings-снапшот для клиента)
  // отдаётся уже абсолютный путь: клиент не знает %TEMP% и строит cwd чата
  // из значения settings-секции.
  const resolvedTempRoot = () => resolveTempRoot(config.tempChat.tempRoot);
  if (!config.tempChat.enabled && !config.sorting.enabled) {
    ctx.logger?.warn?.('chat-organizer: обе функции выключены в конфигурации');
  }

  try {
    const store = new ChatOrganizerStore(ctx);
    ctx.plugin.store = store;

    // RPC для клиентской части. Каждый вызов оборачиваем: ошибка клиента не
    // должна ломать запуск DSH.
    if (ctx.server) {
      ctx.server.provide('dsh-plugin-chat-organizer/store', {
        async list() {
          try {
            return {
              priorities: await store.listPriorities(),
              tempMarks: await store.listTempMarks(),
            };
          } catch (error) {
            ctx.logger?.warn?.('chat-organizer list failed: %o', error);
            return { priorities: {}, tempMarks: {} };
          }
        },
        async setPriority(sessionId, priority) {
          try {
            return await store.setPriority(sessionId, priority);
          } catch (error) {
            ctx.logger?.warn?.('chat-organizer setPriority failed: %o', error);
            return { ok: false, error: String(error?.message ?? error) };
          }
        },
        async clearPriority(sessionId) {
          try {
            await store.clearPriority(sessionId);
            return { ok: true };
          } catch (error) {
            return { ok: false, error: String(error?.message ?? error) };
          }
        },
        async markTemp(sessionId, tempPath) {
          try {
            await store.markTemp(sessionId, tempPath);
            return { ok: true };
          } catch (error) {
            return { ok: false, error: String(error?.message ?? error) };
          }
        },
        async config() {
          return config;
        },
      });
    }

    // Settings DSH накладываются поверх cordis.patch.yml и применяются live.
    let configSource = () => config;
    const refreshConfig = () => {
      const next = configSource();
      Object.assign(config.tempChat, next.tempChat);
      Object.assign(config.sorting, next.sorting);
    };
    ctx.inject(['settings'], (settingsCtx) => {
      settingsCtx.settings.installSection(ctx, SETTINGS_NAMESPACE, Config, {
        tempChat: { ...config.tempChat, resolvedTempRoot: resolvedTempRoot() },
        sorting: { ...config.sorting },
      }, {
        setSource: (current) => {
          configSource = current;
        },
        onChange: refreshConfig,
      });
    });

    // Очистка temp-метаданных при старте — в фоне, ошибки только в лог.
    ctx.effect(() => () => undefined, 'chat-organizer');
    store.cleanupTempMarks(config.tempChat.cleanupDays).catch((error) => {
      ctx.logger?.warn?.('chat-organizer cleanup failed: %o', error);
    });

    if (config.tempChat.cleanupDays > 0) {
      const dayMs = 24 * 60 * 60 * 1000;
      const timer = setInterval(() => {
        store.cleanupTempMarks(config.tempChat.cleanupDays).catch(() => undefined);
      }, dayMs);
      ctx.effect(() => () => clearInterval(timer), 'chat-organizer-cleanup');
    }
  } catch (error) {
    // Финальный предохранитель: плагин не должен ломать старт DSH.
    ctx.logger?.error?.('chat-organizer failed to start: %o', error);
  }
}

function mergeDefaults(raw) {
  return {
    tempChat: { ...DEFAULTS.tempChat, ...(raw.tempChat ?? {}) },
    sorting: { ...DEFAULTS.sorting, ...(raw.sorting ?? {}) },
  };
}

export { PRIORITIES };
