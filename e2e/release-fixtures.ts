import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** E2E 发布管理专用临时发布根目录（仓库 node_modules/.cache 下，纯 ASCII 绝对路径，不触碰真实 /opt/lingcraft） */
const here = path.dirname(fileURLToPath(import.meta.url));

export const RELEASE_E2E_ROOT = path.resolve(here, '../node_modules/.cache/lc-e2e-release');
export const RELEASE_BASE_DIR = path.join(RELEASE_E2E_ROOT, 'base').replace(/\\/g, '/');
export const RELEASE_STATE_ROOT = path.join(RELEASE_E2E_ROOT, 'state').replace(/\\/g, '/');
export const RELEASE_DEPLOY_SECRET_KEY = 'lingcraft-e2e-deploy-secret-key-32bytes';
