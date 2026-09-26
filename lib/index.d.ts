import type { Context } from '@deepseek-ai/cordis';

export const name: string;
export const SETTINGS_NAMESPACE: string;

export interface TempChatConfig {
  enabled: boolean;
  tempRoot: string;
  warnOnCreate: boolean;
  /** Read-only: absolute temp root resolved by the server. */
  resolvedTempRoot: string;
}

export interface SortingConfig {
  enabled: boolean;
}

export interface Config {
  tempChat: TempChatConfig;
  sorting: SortingConfig;
}

export const Config: Config;

export function resolveTempRoot(configured: string | undefined): string;

export function apply(ctx: Context, rawConfig?: Partial<Config>): void;
