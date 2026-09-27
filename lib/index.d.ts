import type { Context } from '@deepseek-ai/cordis';
import type z from '@deepseek-ai/schemastery';

export const name: string;
export const SETTINGS_NAMESPACE: string;

export interface TempChatConfig {
  enabled: boolean;
  tempRoot: string;
  warnOnCreate: boolean;
  /** Read-only: absolute temp root resolved by the server. */
  readonly resolvedTempRoot: string;
}

export interface SortingConfig {
  enabled: boolean;
}

export interface Config {
  tempChat: TempChatConfig;
  sorting: SortingConfig;
}

/** Editable shape accepted from cordis.patch.yml; derived root is server-owned. */
export interface ConfigInput {
  tempChat?: {
    enabled?: boolean;
    tempRoot?: string;
    warnOnCreate?: boolean;
  } | null;
  sorting?: Partial<SortingConfig> | null;
}

/** Runtime Schemastery validator, not a configuration object. */
export const Config: z<ConfigInput, Config>;

export function resolveTempRoot(configured: unknown): string;

export function apply(ctx: Context, rawConfig?: ConfigInput): void;
