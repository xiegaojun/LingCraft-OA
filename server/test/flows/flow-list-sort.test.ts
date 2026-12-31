import type { MockApplication } from '@eggjs/mock';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, dropBusinessTables, executeSql, resetRbacFixtures } from '../helpers/database.ts';

interface FlowItemBody {
  id: number;
  name: string;
  createdAt: string | null;
  updatedAt: string | null;
}

interface FlowListBody {
  list: FlowItemBody[];
  total: number;
  page: number;
  pageSize: number;
}

const METADATA_TABLES = new Set([
  'sys_user',
  'sys_dept',
  'sys_menu',
  'sys_button',
  'sys_menu_button',
  'sys_role',
  'sys_user_role',
  'sys_user_dept',
  'sys_dept_leader',
  'sys_role_menu',
  'sys_role_button',
  'form_def',
  'view_def',
  'dashboard_def',
  'serial_counter',
  'flow_def',
  'flow_instance',
  'flow_task',
  'flow_approval_record',
  'flow_route',
  'flow_cc_record',
]);

function linearDefinition(approverUserIds: number[]) {
  return {
    version: 3,
    nodes: [
      { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
      {
        id: 'approve_1',
        type: 'approval',
        name: '部门审批',
        x: 320,
        y: 160,
        approver: { type: 'user', userIds: approverUserIds },
      },
      { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
      { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
    ],
  };
}

describe('流程设计列表列排序：默认 createdAt 倒序、白名单排序与非法参数 400（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let adminId: number;

  beforeAll(async () => {
    app = await createTestApp();
    const login = await loginAsAdmin(app);
    adminToken = login.token;
    adminId = login.body.data.user.id;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetRbacFixtures();
    await dropBusinessTables(METADATA_TABLES);
    await executeSql('DELETE FROM form_def');
    await executeSql('DELETE FROM view_def');
    await executeSql('DELETE FROM dashboard_def');
    await executeSql('DELETE FROM flow_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function createForm(): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '排序流程表单',
      fields: [{ name: 'reason', label: '事由', type: 'input' }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function createFlow(name: string, formId: number): Promise<FlowItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/flows')).send({
      name,
      formId,
      definition: linearDefinition([adminId]),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FlowItemBody;
  }

  function list(query: string) {
    return withAuth(app.httpRequest().get(`/api/flows${query}`));
  }

  async function listOk(query: string): Promise<FlowListBody> {
    const res = await list(query);
    expect(res.status, query).toBe(200);
    expect(res.body.code).toBe(0);
    return res.body.data as FlowListBody;
  }

  test('默认按 createdAt 倒序（最新在前）；name/id/updatedAt 白名单排序生效', async () => {
    const formId = await createForm();
    const alpha = await createFlow('sortflow Alpha', formId);
    const bravo = await createFlow('sortflow Bravo', formId);
    const charlie = await createFlow('sortflow Charlie', formId);
    await executeSql('UPDATE flow_def SET created_at = ? WHERE id = ?', ['2026-01-01 00:00:01', alpha.id]);
    await executeSql('UPDATE flow_def SET created_at = ? WHERE id = ?', ['2026-01-01 00:00:03', bravo.id]);
    await executeSql('UPDATE flow_def SET created_at = ? WHERE id = ?', ['2026-01-01 00:00:02', charlie.id]);
    await executeSql('UPDATE flow_def SET updated_at = ? WHERE id = ?', ['2026-02-01 00:00:03', alpha.id]);
    await executeSql('UPDATE flow_def SET updated_at = ? WHERE id = ?', ['2026-02-01 00:00:01', bravo.id]);
    await executeSql('UPDATE flow_def SET updated_at = ? WHERE id = ?', ['2026-02-01 00:00:02', charlie.id]);

    const keyword = encodeURIComponent('sortflow');
    expect((await listOk(`?keyword=${keyword}`)).list.map((flow) => flow.id)).toEqual([
      bravo.id,
      charlie.id,
      alpha.id,
    ]);
    expect((await listOk(`?keyword=${keyword}&sortField=name&sortOrder=asc`)).list.map((flow) => flow.name)).toEqual([
      'sortflow Alpha',
      'sortflow Bravo',
      'sortflow Charlie',
    ]);
    expect((await listOk(`?keyword=${keyword}&sortField=id&sortOrder=asc`)).list.map((flow) => flow.id)).toEqual([
      alpha.id,
      bravo.id,
      charlie.id,
    ]);
    expect(
      (await listOk(`?keyword=${keyword}&sortField=updatedAt&sortOrder=desc`)).list.map((flow) => flow.id),
    ).toEqual([alpha.id, charlie.id, bravo.id]);
    expect((await listOk(`?keyword=${keyword}&sortOrder=asc`)).list.map((flow) => flow.id)).toEqual([
      alpha.id,
      charlie.id,
      bravo.id,
    ]);
  });

  test('非法排序字段或方向返回 400 明确提示', async () => {
    const cases: Array<{ query: string; message: string }> = [
      { query: '?sortField=ghost&sortOrder=asc', message: '不支持的排序字段「ghost」' },
      { query: `?sortField=${encodeURIComponent("name' OR 1=1 --")}&sortOrder=asc`, message: '不支持的排序字段' },
      { query: '?sortField=name&sortOrder=DESC', message: '不支持的排序方向' },
      { query: '?sortOrder=up', message: '不支持的排序方向' },
    ];
    for (const item of cases) {
      const res = await list(item.query);
      expect(res.status, item.query).toBe(400);
      expect(res.body.code, item.query).toBe(400);
      expect(res.body.message, item.query).toContain(item.message);
    }
  });
});
