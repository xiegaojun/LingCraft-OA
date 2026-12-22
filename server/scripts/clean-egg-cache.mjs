#!/usr/bin/env node
// Removes Egg's cached build artifacts (server/.egg) before a test run.
// The cached tegg manifest is only invalidated on config/lockfile changes, not when new
// modules are added under app/module/* — a stale cache would silently skip new modules.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const eggCacheDir = path.join(serverDir, '.egg');
await fs.promises.rm(eggCacheDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`[clean-egg-cache] removed ${eggCacheDir}`);
