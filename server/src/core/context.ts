import type { DatabaseSync } from 'node:sqlite';
import type { Router } from 'express';
import type { ZaloSender } from '../../../shared/src/contracts.js';
import type { AppConfig } from './config.js';
import type { Logger } from './logger.js';

export interface AppContext {
  readonly db: DatabaseSync;
  readonly config: AppConfig;
  readonly dataDir: string;
  readonly screenshotsDir: string;
  readonly now: () => Date;
  readonly logger: Logger;
  readonly zaloSender: ZaloSender;
  setZaloSender(sender: ZaloSender): void;
}

export interface ModuleDefinition {
  router: Router;
  start?: () => Promise<void> | void;
  stop?: () => Promise<void> | void;
}
