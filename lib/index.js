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
  const config = mergeDefaults(rawConfig);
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
      const next = configSource();
      if (next.tempChat.resolvedTempRoot !== undefined) {
        // В config.tempChat держим только редактируемые поля; resolved
        // вычисляется на лету в configSource, поэтому сюда не копируем его
        // (иначе замыкание зациклится).
      }
      Object.assign(config.tempChat, next.tempChat);
      Object.assign(config.sorting, next.sorting);
    };
    ctx.inject(['settings'], (settingsCtx) => {
      settingsCtx.settings.installSection(ctx, SETTINGS_NAMESPACE, Config, {
        tempChat: { ...config.tempChat, resolvedTempRoot: resolveTempRoot(config.tempChat.tempRoot) },
        sorting: { ...config.sorting },
      }, {
        setSource: (current) => {
          // Обёртка: при каждом get() к источнику пересчитываем resolved из
          // актуального tempRoot — тогда снапшот не «замерзает» значением
          // на момент старта.
          configSource = () => ({
            tempChat: {
              enabled: current.tempChat?.enabled ?? config.tempChat.enabled,
              tempRoot: current.tempChat?.tempRoot ?? config.tempChat.tempRoot,
              warnOnCreate: current.tempChat?.warnOnCreate ?? config.tempChat.warnOnCreate,
              resolvedTempRoot: resolveTempRoot(current.tempChat?.tempRoot ?? config.tempChat.tempRoot),
            },
            sorting: { ...config.sorting },
          });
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
  return {
    tempChat: { ...DEFAULTS.tempChat, ...(raw.tempChat ?? {}) },
    sorting: { ...DEFAULTS.sorting, ...(raw.sorting ?? {}) },
  };
}
