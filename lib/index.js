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
  // Только для чтения: абсолютный temp-корень, который сервер резолвит
  // (os.tmpdir() при пустом tempRoot). Клиент строит cwd temp-чатов из него.
  resolvedTempRoot: z.string().default(''),
});

const SortingConfig = z.object({
  enabled: z.boolean().default(true),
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
  },
  sorting: {
    enabled: true,
  },
};

// Резолв temp-корня. Правила:
// - пусто → системный temp + /dsh-temp-chats;
// - %-переменные и относительные пути → fallback (сервер НЕ разворачивает
//   env-переменные и НЕ резолвит относительно CWD процесса — это осознанно);
// - иначе — как введено (абсолютный путь).
export function resolveTempRoot(configured) {
  const fallback = path.join(tmpdir(), 'dsh-temp-chats');
  if (typeof configured !== 'string') return fallback;
  const trimmed = configured.trim();
  if (!trimmed || trimmed.includes('%')) return fallback;
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    return path.resolve(trimmed);
  }
  return fallback;
}

export function apply(ctx, rawConfig = {}) {
  // Валидируем слой cordis.patch.yml через ту же схему, что и settings-секция:
  // строка 'yes' вместо boolean или кривой YAML не должна «включать»
  // выключенный плагин из-за strict-сравнения === в клиентских гейтах.
  // Кривой слой не должен ронять плагин — падаем на дефолты с warning.
  let validated = {};
  try {
    validated = Config(rawConfig ?? {});
  } catch (error) {
    // Кривой слой (например, enabled: 'yes' вместо boolean) отбрасываем
    // целиком — сырой raw протекал бы в гейты после сброса settings-секции.
    ctx.logger?.warn?.('chat-organizer: невалидный cordis.patch.yml, использую дефолты:', error?.message ?? error);
  }
  const config = mergeDefaults(validated);
  if (!config.tempChat.enabled && !config.sorting.enabled) {
    ctx.logger?.warn?.('chat-organizer: обе функции выключены в конфигурации');
  }

  try {
    // Settings DSH накладываются поверх cordis.patch.yml и применяются live.
    // resolvedTempRoot пересчитывается при каждом изменении tempRoot
    // (refreshConfig мутирует config, снапшот отдаёт свежее значение через
    // configSource-обёртку ниже).
    let configSource = () => ({
      tempChat: { ...config.tempChat, resolvedTempRoot: resolveTempRoot(config.tempChat.tempRoot) },
      sorting: { ...config.sorting },
    });
    const refreshConfig = () => {
      // Синхронизируем редактируемые поля; resolvedTempRoot НЕ копируем в
      // config.tempChat — он вычисляется на лету в configSource (иначе
      // замыкание зациклится), а наружу отдаётся только через снапшот.
      const next = configSource();
      Object.assign(config.tempChat, {
        enabled: next.tempChat.enabled,
        tempRoot: next.tempChat.tempRoot,
        warnOnCreate: next.tempChat.warnOnCreate,
      });
      Object.assign(config.sorting, next.sorting);
    };
    ctx.inject(['settings'], (settingsCtx) => {
      settingsCtx.settings.installSection(ctx, SETTINGS_NAMESPACE, Config, {
        tempChat: { ...config.tempChat, resolvedTempRoot: resolveTempRoot(config.tempChat.tempRoot) },
        sorting: { ...config.sorting },
      }, {
        setSource: (get) => {
          // setSource передаёт ГЕТТЕР текущей конфигурации секции (не значение!).
          // Обёртка: при каждом получении пересчитываем resolvedTempRoot из
          // актуального tempRoot — тогда снапшот не «замерзает» значением
          // на момент старта. Геттер может вернуть undefined (секция сброшена) —
          // тогда используем базовые значения.
          configSource = () => {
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
        },
        onChange: refreshConfig,
      });
    });
  } catch (error) {
    // Финальный предохранитель: плагин не должен ломать старт DSH.
    ctx.logger?.error?.('chat-organizer failed to start: %o', error);
  }
}

function mergeDefaults(raw) {
  // Config(...) нормализует значения (default/boolean), но слои сохраняем
  // явным перечислением полей — случайные ключи из кривого YAML не тащим.
  const sanitized = isRecord(raw?.tempChat)
    ? { enabled: raw.tempChat.enabled, tempRoot: raw.tempChat.tempRoot, warnOnCreate: raw.tempChat.warnOnCreate }
    : {};
  const sorting = isRecord(raw?.sorting) ? { enabled: raw.sorting.enabled } : {};
  return {
    tempChat: { ...DEFAULTS.tempChat, ...sanitized },
    sorting: { ...DEFAULTS.sorting, ...sorting },
  };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
