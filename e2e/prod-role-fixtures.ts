import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 生产环境角色 Seam B 专用临时发布根目录（仓库 node_modules/.cache 下，纯 ASCII 绝对路径，不触碰真实 /opt/lingcraft） */
const here = path.dirname(fileURLToPath(import.meta.url));

export const PROD_ROLE_E2E_ROOT = path.resolve(here, '../node_modules/.cache/lc-e2e-release-prodrole');
export const PROD_ROLE_RELEASE_BASE_DIR = path.join(PROD_ROLE_E2E_ROOT, 'base').replace(/\\/g, '/');
export const PROD_ROLE_RELEASE_STATE_ROOT = path.join(PROD_ROLE_E2E_ROOT, 'state').replace(/\\/g, '/');
export const PROD_ROLE_DB_NAME = 'LingCraft-OA-prodrole-test';
export const PROD_ROLE_DEPLOY_SECRET_KEY = 'lingcraft-e2e-prod-role-deploy-secret-key-32bytes';
