import type { Context } from '@deepseek-ai/cordis';

export const name: string;
export const SETTINGS_NAMESPACE: string;

export interface TempChatConfig {
  enabled: boolean;
  tempRoot: string;
  warnOnCreate: boolean;
  cleanupDays: number;
}

export interface SortingConfig {
  enabled: boolean;
  priorityOrder: boolean;
}

export interface Config {
  tempChat: TempChatConfig;
  sorting: SortingConfig;
}

export const Config: Config;

export const PRIORITIES: Record<'pinned' | 'high' | 'normal', number>;

export class ChatOrganizerStore {
  constructor(ctx: Context);
  init(): Promise<{ priorities: Record<string, unknown>; tempMarks: Record<string, unknown> }>;
  settled<T = unknown>(): Promise<unknown>;
  getPriority(sessionId: string): Promise<number>;
  listPriorities(): Promise<Record<string, unknown>>;
  setPriority(sessionId: string, priority: 'pinned' | 'high' | 'normal'): Promise<{ priority: number; level: string; updatedAt: number }>;
  clearPriority(sessionId: string): Promise<void>;
  markTemp(sessionId: string, tempPath: string): Promise<void>;
  unmarkTemp(sessionId: string): Promise<void>;
  listTempMarks(): Promise<Record<string, { tempPath: string; createdAt: number }>>;
  cleanupTempMarks(cutoffDays: number): Promise<number>;
}

export function resolveTempRoot(configured: string): string;

export function apply(ctx: Context, rawConfig?: Partial<Config>): void;
