#!/usr/bin/env node
// Removes the server build output directory (server/dist) produced by `tsc -p tsconfig.build.json`.
// Legacy in-place tsc output (if any) is cleaned separately by `tsc -b --clean`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(serverDir, 'dist');
await fs.promises.rm(distDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`[clean-build] removed ${distDir}`);
