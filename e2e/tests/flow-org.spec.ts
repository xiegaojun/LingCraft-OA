import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  apiPut,
  cleanupTestData,
  connectFlowNodes,
  fillEdgeButtonName,
  loginAsAdmin,
  loginToken,
  openFlowDesignWindow,
  pickDeptDialogOptions,
  pickFrom,
} from '../helpers';

/** 组织审批/抄送用例后清理测试数据（含部门树） */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, {
    users: true,
    roles: true,
    menus: true,
    views: true,
    flows: true,
    forms: true,
    depts: true,
  });
});

interface SavedFlowBody {
  id: number;
  name: string;
  formId: number | null;
  definition: {
    version: number;
    nodes: Array<{
      id: string;
      type: string;
      name: string;
      approver?: { type: string; userIds?: number[]; deptIds?: number[] };
      multiMode?: string;
    }>;
    edges: Array<{
      id: string;
      sourceNodeId: string;
      targetNodeId: string;
      button?: { name: string; icon?: string | null } | null;
      cc?: { type: string; userIds?: number[]; roleIds?: number[]; deptIds?: number[] } | null;
    }>;
  };
}

interface TodoBody {
  list: Array<{ taskId: number; instanceId: number }>;
}

interface CcBody {
  list: Array<{ instanceId: number; recordId: number; nodeId: string; nodeName: string }>;
}

test.describe('流程设计器单向箭头 + 审批/抄送「指定组织」（Seam B）', () => {
  test('画布单向箭头、全局部门弹窗多选配置组织审批与抄送、保存后提交快照校验', async ({ page, request }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);

    // ---------- 夹具：部门树（含子部门）+ 部门直属成员 + 流程中心角色 + 表单 ----------
    const centerMenuId = await (async () => {
      const menus = await apiGetList<{ id: number; code: string | null }>(request, token, '/api/menus');
      const menu = menus.find((item) => item.code === 'flow-center');
      expect(menu, '内置菜单 flow-center').toBeTruthy();
      return menu!.id;
    })();
    const centerRole = (await apiPost(request, token, '/api/roles', {
      name: 'org-flow-center-role',
      menuIds: [centerMenuId],
      buttonIds: [],
    })) as { id: number };
    const parentDept = (await apiPost(request, token, '/api/depts', {
      name: '研发部',
      parentId: null,
      sort: 0,
    })) as { id: number };
    const childDept = (await apiPost(request, token, '/api/depts', {
      name: '前端组',
      parentId: parentDept.id,
      sort: 0,
    })) as { id: number };
    const productDept = (await apiPost(request, token, '/api/depts', {
      name: '产品部',
      parentId: null,
      sort: 1,
    })) as { id: number };

    const createDeptUser = async (username: string, name: string, deptIds: number[]): Promise<{ id: number }> =>
      (await apiPost(request, token, '/api/users', {
        username,
        name,
        password: `${username}-pass`,
        roleIds: [centerRole.id],
        deptIds,
      })) as { id: number };

    const approver = await createDeptUser('org_approver', '组织审批人', [parentDept.id]);
    const disabledMember = await createDeptUser('org_disabled', '停用成员', [parentDept.id]);
    expect((await apiPut(request, token, `/api/users/${disabledMember.id}`, { status: 'disabled' })).id).toBe(
      disabledMember.id,
    );
    const childMember = await createDeptUser('org_child', '子部门成员', [childDept.id]);
    const ccMember = await createDeptUser('org_cc_b', '产品抄送人', [productDept.id]);
    const lateMember = (await apiPost(request, token, '/api/users', {
      username: 'org_late',
      name: '后加成员',
      password: 'org_late-pass',
      roleIds: [centerRole.id],
    })) as { id: number };

    const form = (await apiPost(request, token, '/api/forms', {
      name: '组织审批单',
      tableName: 'e2e_t91_org',
      fields: [{ name: 'reason', label: '事由', type: 'input', required: true }],
    })) as { id: number };

    // ---------- 1. 设计器：指定组织审批（全局部门弹窗）+ 指定组织抄送（多选部门）+ 单向箭头 ----------
    await loginAsAdmin(page);
    const designWin = await openFlowDesignWindow(page);
    await designWin.getByTestId('window-maximize').click();
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await designWin.getByTestId('flow-name-input').fill('组织审批流程');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), '组织审批单');

    const canvas = designWin.getByTestId('flow-canvas');
    await designWin.getByTestId('flow-palette-start').click();
    await expect(canvas.locator('[data-testid="flow-node"][data-node-name="开始"]')).toBeVisible();
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(canvas.locator('[data-testid="flow-node"][data-node-name="审批"]')).toBeVisible();

    // 审批人类型新增「指定组织」：经全局部门弹窗选择（多选弹窗）
    await pickFrom(page, designWin.getByTestId('flow-approver-type-select'), '指定组织');
    await expect(designWin.getByTestId('flow-approver-dept-select')).toBeVisible();
    await pickDeptDialogOptions(
      page,
      designWin.getByTestId('flow-approver-dept-select'),
      'flow-approver-dept-select-picker',
      ['研发部'],
    );
    await expect(designWin.getByTestId('flow-approver-dept-select')).toContainText('研发部');

    await designWin.getByTestId('flow-palette-end').click();
    await expect(canvas.locator('[data-testid="flow-node"][data-node-name="结束"]')).toBeVisible();

    // 连线：开始 → 审批；审批 → 结束
    await connectFlowNodes(designWin, '开始', '审批');
    await connectFlowNodes(designWin, '审批', '结束');
    await fillEdgeButtonName(designWin, '同意');

    // P1 单向箭头：每条连线只保留终点箭头 marker（起点无 marker、终点有实心箭头路径）
    const edges = canvas.locator('.lf-edge');
    await expect(edges).toHaveCount(2);
    for (let index = 0; index < 2; index += 1) {
      const arrowState = await edges.nth(index).evaluate((edgeEl) => {
        const polyline = edgeEl.querySelector('polyline');
        const startPaths = Array.from(edgeEl.querySelectorAll('marker[id^="marker-start-"] path'));
        const endPaths = Array.from(edgeEl.querySelectorAll('marker[id^="marker-end-"] path'));
        return {
          polylineMarkerStart: polyline?.getAttribute('marker-start') ?? null,
          polylineMarkerEnd: polyline?.getAttribute('marker-end') ?? null,
          startPathD: startPaths.map((path) => path.getAttribute('d') ?? ''),
          endPathD: endPaths.map((path) => path.getAttribute('d') ?? ''),
        };
      });
      expect(arrowState.polylineMarkerStart, '连线不应引用起点 marker').toBeNull();
      expect(arrowState.polylineMarkerEnd, '连线应引用终点 marker').toMatch(/^url\(#marker-end-/);
      expect(
        arrowState.startPathD.every((d) => d === ''),
        '起点不应有箭头路径',
      ).toBe(true);
      expect(
        arrowState.endPathD.some((d) => d.length > 0),
        '终点应有箭头路径',
      ).toBe(true);
    }

    // 抄送新增「指定组织」：全局部门弹窗可多选部门（当前选中的审批出线为 审批 → 结束）
    await pickFrom(page, designWin.getByTestId('flow-edge-cc-type'), '指定组织');
    await expect(designWin.getByTestId('flow-edge-cc-dept-select')).toBeVisible();
    await pickDeptDialogOptions(
      page,
      designWin.getByTestId('flow-edge-cc-dept-select'),
      'flow-edge-cc-dept-select-picker',
      ['研发部', '产品部'],
    );
    await expect(designWin.getByTestId('flow-edge-cc-dept-select')).toContainText('研发部');
    await expect(designWin.getByTestId('flow-edge-cc-dept-select')).toContainText('产品部');

    // 保存：后端接受指定组织配置并原样落库
    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('组织审批流程');

    const savedFlows = await apiGetList<SavedFlowBody>(request, token, '/api/flows');
    const saved = savedFlows.find((flow) => flow.name === '组织审批流程')!;
    expect(saved).toBeTruthy();
    expect(saved.definition.version).toBe(3);
    const approvalNode = saved.definition.nodes.find((node) => node.type === 'approval')!;
    expect(approvalNode.approver).toEqual({ type: 'dept', deptIds: [parentDept.id] });
    const approvalOutEdge = saved.definition.edges.find((edge) => edge.sourceNodeId === approvalNode.id)!;
    expect(approvalOutEdge.button).toEqual({ name: '同意', icon: null, commentEnabled: false });
    expect(approvalOutEdge.cc).toEqual({ type: 'dept', deptIds: [parentDept.id, productDept.id] });

    // ---------- 2. 提交快照：审批/抄送均按提交瞬间所选部门的直属启用成员展开 ----------
    const record = (await apiPost(request, token, `/api/forms/${form.id}/records`, { reason: '年假申请' })) as {
      id: number;
    };
    const submitted = (await apiPost(request, token, '/api/flows/submit', {
      formId: form.id,
      recordId: record.id,
    })) as { instance: { id: number; status: string } };
    const instanceId = submitted.instance.id;
    expect(submitted.instance.status).toBe('running');

    // 提交后新增的产品部成员不进入本次实例快照
    await apiPut(request, token, `/api/users/${lateMember.id}`, { deptIds: [productDept.id] });

    // 审批人快照：仅研发部直属启用成员（不含子部门/停用成员）成为任务处理人
    const detail = (await apiGet(request, token, `/api/flow-center/instances/${instanceId}`)) as {
      tasks: Array<{ assigneeId: number; status: string }>;
    };
    expect(detail.tasks.map((task) => task.assigneeId)).toEqual([approver.id]);

    // 运行时：审批人处理待办（API）→ 沿审批出线流转生成抄送记录
    const approverToken = await loginToken(request, 'org_approver', 'org_approver-pass');
    const todo = (await apiGet(request, approverToken, '/api/flow-center/todo')) as TodoBody;
    expect(todo.list).toHaveLength(1);
    const approved = (await apiPost(
      request,
      approverToken,
      `/api/flow-center/tasks/${todo.list[0].taskId}/approve`,
      {},
    )) as { instance: { status: string } };
    expect(approved.instance.status).toBe('approved');

    // 抄送快照：产品部直属启用成员收到抄送；子部门成员与提交后新增成员没有抄送
    const ccToken = await loginToken(request, 'org_cc_b', 'org_cc_b-pass');
    const ccList = (await apiGet(request, ccToken, '/api/flow-center/cc')) as CcBody;
    expect(ccList.list).toHaveLength(1);
    expect(ccList.list[0]).toMatchObject({
      instanceId,
      recordId: record.id,
      nodeId: approvalNode.id,
      nodeName: approvalNode.name,
    });
    const childToken = await loginToken(request, 'org_child', 'org_child-pass');
    expect(((await apiGet(request, childToken, '/api/flow-center/cc')) as CcBody).list).toHaveLength(0);
    expect(((await apiGet(request, childToken, '/api/flow-center/todo')) as TodoBody).list).toHaveLength(0);
    const lateToken = await loginToken(request, 'org_late', 'org_late-pass');
    expect(((await apiGet(request, lateToken, '/api/flow-center/cc')) as CcBody).list).toHaveLength(0);
    expect(childMember.id).toBeGreaterThan(0);
    expect(ccMember.id).toBeGreaterThan(0);
  });
});
