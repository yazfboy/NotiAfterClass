import type { DatabaseSync } from 'node:sqlite';
import type { Router } from 'express';
import type { ZaloSender } from '../../../shared/src/contracts.js';
import type { AppConfig } from './config.js';
import type { Logger } from './logger.js';

export interface ActiveOpState {
  activeOps: number;
  exclusiveLocked: boolean;
}

const activeOpStateByDb = new WeakMap<DatabaseSync, ActiveOpState>();

export function getActiveOpState(db: DatabaseSync): ActiveOpState {
  let state = activeOpStateByDb.get(db);
  if (!state) {
    state = { activeOps: 0, exclusiveLocked: false };
    activeOpStateByDb.set(db, state);
  }
  return state;
}

export function tryAcquireSharedOp(db: DatabaseSync): (() => void) | null {
  const state = getActiveOpState(db);
  if (state.exclusiveLocked) {
    return null;
  }
  state.activeOps += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.activeOps = Math.max(0, state.activeOps - 1);
  };
}

export function tryAcquireExclusiveOp(db: DatabaseSync): (() => void) | null {
  const state = getActiveOpState(db);
  if (state.exclusiveLocked || state.activeOps > 0) {
    return null;
  }
  state.exclusiveLocked = true;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.exclusiveLocked = false;
  };
}

export interface AppContext {
  readonly db: DatabaseSync;
  readonly config: AppConfig;
  readonly dataDir: string;
  readonly screenshotsDir: string;
  readonly now: () => Date;
  readonly logger: Logger;
  readonly zaloSender: ZaloSender;
  readonly activeOpState: ActiveOpState;
  setZaloSender(sender: ZaloSender): void;
}

export interface ModuleDefinition {
  router: Router;
  start?: () => Promise<void> | void;
  stop?: () => Promise<void> | void;
}
