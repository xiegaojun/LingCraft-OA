import { expect, test, type Locator } from '@playwright/test';
import {
  adminSession,
  apiGetList,
  apiPost,
  cleanupTestData,
  connectFlowNodesByAnchorSide,
  fillEdgeButtonName,
  flowNode,
  flowNodeAnchorPoint,
  loginAsAdmin,
  openFlowDesignWindow,
  pickFrom,
  pickRemoteUserSelect,
} from '../helpers';

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, views: true, flows: true, forms: true });
});

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

interface EdgeEndpoints {
  first: Point;
  last: Point;
}

/** 节点主体图形（rect / circle）的屏幕包围盒（不含选中后挂载的锚点圆圈） */
async function shapeBox(canvas: Locator, name: string): Promise<Box> {
  const box = await flowNode(canvas, name).locator('rect, circle').first().boundingBox();
  if (!box) throw new Error(`节点「${name}」图形不可见`);
  return { left: box.x, top: box.y, width: box.width, height: box.height };
}

/** 读取画布全部连线 polyline 的起点/终点屏幕坐标（经 getScreenCTM 换算，随缩放平移一致） */
async function readEdgeEndpoints(canvas: Locator): Promise<EdgeEndpoints[]> {
  return canvas.evaluate((root) => {
    const polylines = Array.from(root.querySelectorAll<SVGPolylineElement>('.lf-edge polyline'));
    return polylines.map((polyline) => {
      const matrix = polyline.getScreenCTM();
      const toScreen = (index: number) => {
        const item = polyline.points.getItem(index);
        if (!matrix) return { x: item.x, y: item.y };
        const point = new DOMPoint(item.x, item.y).matrixTransform(matrix);
        return { x: point.x, y: point.y };
      };
      return { first: toScreen(0), last: toScreen(polyline.points.numberOfItems - 1) };
    });
  });
}

/** 点相对节点主体包围盒的归一化坐标（u: 0 左 → 1 右；v: 0 上 → 1 下；消除画布缩放/平移影响） */
function normalized(point: Point, box: Box): { u: number; v: number } {
  return { u: (point.x - box.left) / box.width, v: (point.y - box.top) / box.height };
}

/** 在连线集合中查找起点/终点分别落在指定节点侧向的连线（侧向用归一化坐标期望值表达） */
function findEdge(
  edges: EdgeEndpoints[],
  firstBox: Box,
  firstExpected: { u: number; v: number },
  lastBox: Box,
  lastExpected: { u: number; v: number },
): EdgeEndpoints | undefined {
  const near = (actual: { u: number; v: number }, expected: { u: number; v: number }) =>
    Math.abs(actual.u - expected.u) < 0.1 && Math.abs(actual.v - expected.v) < 0.1;
  return edges.find(
    (edge) =>
      near(normalized(edge.first, firstBox), firstExpected) && near(normalized(edge.last, lastBox), lastExpected),
  );
}

test.describe('流程设计器连线出入线锚点（Seam B）', () => {
  test('连线锚定审批节点上/下侧并保存，重新打开后出线与入线位置保持一致', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '锚点设计表单',
      tableName: 'e2e_flow_edge_anchors',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };

    await loginAsAdmin(page);
    const designWin = await openFlowDesignWindow(page);
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await designWin.getByTestId('flow-name-input').fill('锚点流程');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), form.name);

    const canvas = designWin.getByTestId('flow-canvas');
    await designWin.getByTestId('flow-palette-start').click();
    await designWin.getByTestId('flow-palette-approval').click();
    await pickRemoteUserSelect(page, designWin.getByTestId('flow-approver-select'), ['超级管理员'], {
      multiple: true,
    });
    await designWin.getByTestId('flow-palette-end').click();

    // 开始节点唯一右锚点出线 → 审批节点上锚点入线；审批节点下锚点出线 → 结束节点唯一左锚点入线
    await connectFlowNodesByAnchorSide(designWin, '开始', 'right', '审批', 'top');
    await connectFlowNodesByAnchorSide(designWin, '审批', 'bottom', '结束', 'left');
    await fillEdgeButtonName(designWin, '同意');

    // 保存前：两条连线的端点分别落在开始右侧/审批上侧、审批下侧/结束左侧（非默认左右两端）
    const boxesBefore = {
      start: await shapeBox(canvas, '开始'),
      approval: await shapeBox(canvas, '审批'),
      end: await shapeBox(canvas, '结束'),
    };
    const edgesBefore = await readEdgeEndpoints(canvas);
    expect(edgesBefore).toHaveLength(2);
    const startToApprovalBefore = findEdge(edgesBefore, boxesBefore.start, { u: 1, v: 0.5 }, boxesBefore.approval, {
      u: 0.5,
      v: 0,
    });
    expect(startToApprovalBefore, '开始右侧 → 审批上侧').toBeDefined();
    const approvalToEndBefore = findEdge(edgesBefore, boxesBefore.approval, { u: 0.5, v: 1 }, boxesBefore.end, {
      u: 0,
      v: 0.5,
    });
    expect(approvalToEndBefore, '审批下侧 → 结束左侧').toBeDefined();

    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('锚点流程');

    // 落库 DSL：边保存出线/入线方向（开始 right、结束 left、审批上/下锚点）
    interface SavedEdge {
      id: string;
      sourceNodeId: string;
      targetNodeId: string;
      sourceAnchor?: string;
      targetAnchor?: string;
    }
    interface SavedFlow {
      id: number;
      name: string;
      definition: { nodes: Array<{ id: string; type: string }>; edges: SavedEdge[] };
    }
    const savedFlows = await apiGetList<SavedFlow>(request, token, '/api/flows');
    const saved = savedFlows.find((flow) => flow.name === '锚点流程')!;
    const nodeTypeById = new Map(saved.definition.nodes.map((node) => [node.id, node.type]));
    const startOutEdge = saved.definition.edges.find((edge) => nodeTypeById.get(edge.sourceNodeId) === 'start')!;
    const approvalOutEdge = saved.definition.edges.find((edge) => nodeTypeById.get(edge.sourceNodeId) === 'approval')!;
    expect(startOutEdge.sourceAnchor).toBe('right');
    expect(startOutEdge.targetAnchor).toBe('top');
    expect(approvalOutEdge.sourceAnchor).toBe('bottom');
    expect(approvalOutEdge.targetAnchor).toBe('left');

    // 重新打开：出线/入线位置与保存前一致（不跳回节点左右两端）
    await designWin
      .getByTestId('flow-table')
      .locator('.el-table__row')
      .filter({ hasText: '锚点流程' })
      .getByTestId('flow-edit-btn')
      .click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await expect(canvas.locator('.lf-edge')).toHaveCount(2);
    const boxesAfter = {
      start: await shapeBox(canvas, '开始'),
      approval: await shapeBox(canvas, '审批'),
      end: await shapeBox(canvas, '结束'),
    };
    const edgesAfter = await readEdgeEndpoints(canvas);
    expect(edgesAfter).toHaveLength(2);
    const startToApprovalAfter = findEdge(edgesAfter, boxesAfter.start, { u: 1, v: 0.5 }, boxesAfter.approval, {
      u: 0.5,
      v: 0,
    });
    expect(startToApprovalAfter, '重开后：开始右侧 → 审批上侧').toBeDefined();
    const approvalToEndAfter = findEdge(edgesAfter, boxesAfter.approval, { u: 0.5, v: 1 }, boxesAfter.end, {
      u: 0,
      v: 0.5,
    });
    expect(approvalToEndAfter, '重开后：审批下侧 → 结束左侧').toBeDefined();

    // 保存前后按节点包围盒归一化的端点位置一致
    for (const [beforePoint, afterPoint, beforeBox, afterBox] of [
      [startToApprovalBefore!.first, startToApprovalAfter!.first, boxesBefore.start, boxesAfter.start],
      [startToApprovalBefore!.last, startToApprovalAfter!.last, boxesBefore.approval, boxesAfter.approval],
      [approvalToEndBefore!.first, approvalToEndAfter!.first, boxesBefore.approval, boxesAfter.approval],
      [approvalToEndBefore!.last, approvalToEndAfter!.last, boxesBefore.end, boxesAfter.end],
    ] as const) {
      const before = normalized(beforePoint, beforeBox);
      const after = normalized(afterPoint, afterBox);
      expect(Math.abs(after.u - before.u)).toBeLessThan(0.05);
      expect(Math.abs(after.v - before.v)).toBeLessThan(0.05);
    }
  });

  test('开始节点显示四向 4 个锚点，可从任意方向出线且出线仍限 1 条', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '开始锚点表单',
      tableName: 'e2e_flow_start_anchors',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };

    await loginAsAdmin(page);
    const designWin = await openFlowDesignWindow(page);
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await designWin.getByTestId('flow-name-input').fill('四向开始流程');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), form.name);

    const canvas = designWin.getByTestId('flow-canvas');
    await designWin.getByTestId('flow-palette-start').click();
    await designWin.getByTestId('flow-palette-approval').click();
    await pickRemoteUserSelect(page, designWin.getByTestId('flow-approver-select'), ['超级管理员'], {
      multiple: true,
    });
    await designWin.getByTestId('flow-palette-end').click();

    // 开始节点选中后渲染上/右/下/左 4 个锚点
    const startNode = flowNode(canvas, '开始');
    await startNode.click();
    await expect(startNode.locator('.lf-anchor .lf-node-anchor')).toHaveCount(4);

    // 从开始节点下锚点拉出唯一出线到审批节点（非旧版右侧锚点）
    await connectFlowNodesByAnchorSide(designWin, '开始', 'bottom', '审批', 'left');
    await expect(canvas.locator('.lf-edge')).toHaveCount(1);

    // 再次从开始节点上锚点拉向结束节点：仍限 1 条出线，拦截并提示，不新增连线
    await startNode.click();
    const anchors = startNode.locator('.lf-anchor .lf-node-anchor');
    await expect(anchors).toHaveCount(4);
    const startTop = await flowNodeAnchorPoint(startNode, 'top');
    let fromPoint = startTop;
    let minDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index < 4; index += 1) {
      const box = await anchors.nth(index).boundingBox();
      if (!box) continue;
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      const distance = (cx - startTop.x) ** 2 + (cy - startTop.y) ** 2;
      if (distance < minDistance) {
        minDistance = distance;
        fromPoint = { x: cx, y: cy };
      }
    }
    const endLeft = await flowNodeAnchorPoint(flowNode(canvas, '结束'), 'left');
    await page.mouse.move(fromPoint.x, fromPoint.y);
    await page.mouse.down();
    await page.mouse.move(fromPoint.x + 8, fromPoint.y + 4, { steps: 3 });
    await page.mouse.move(endLeft.x, endLeft.y, { steps: 12 });
    await page.waitForTimeout(30);
    await page.mouse.up();
    await expect(designWin.getByTestId('flow-designer-hint')).toContainText('开始节点只能有一条出线');
    await expect(canvas.locator('.lf-edge')).toHaveCount(1);
  });

  test('其它节点从多个方向连入开始节点（多条入线）保存回读，出线非右侧方向保持', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '开始入线表单',
      tableName: 'e2e_flow_start_incoming',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };

    await loginAsAdmin(page);
    const designWin = await openFlowDesignWindow(page);
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await designWin.getByTestId('flow-name-input').fill('开始四向入线流程');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), form.name);

    const canvas = designWin.getByTestId('flow-canvas');
    await designWin.getByTestId('flow-palette-start').click();
    await designWin.getByTestId('flow-palette-approval').click();
    await pickRemoteUserSelect(page, designWin.getByTestId('flow-approver-select'), ['超级管理员'], {
      multiple: true,
    });
    await designWin.getByTestId('flow-palette-approval').click();
    await pickRemoteUserSelect(page, designWin.getByTestId('flow-approver-select'), ['超级管理员'], {
      multiple: true,
    });
    await designWin.getByTestId('flow-palette-end').click();

    // 开始(下) → 审批(左)；审批(下) → 审批2(上)；审批2(右) → 结束(左)
    await connectFlowNodesByAnchorSide(designWin, '开始', 'bottom', '审批', 'left');
    await connectFlowNodesByAnchorSide(designWin, '审批', 'bottom', '审批2', 'top');
    await fillEdgeButtonName(designWin, '同意');
    await connectFlowNodesByAnchorSide(designWin, '审批2', 'right', '结束', 'left');
    await fillEdgeButtonName(designWin, '通过');
    // 两个审批节点分别从不同方向（上 / 左）连入开始节点（退回发起人）
    await connectFlowNodesByAnchorSide(designWin, '审批', 'top', '开始', 'top');
    await fillEdgeButtonName(designWin, '退回发起人');
    await connectFlowNodesByAnchorSide(designWin, '审批2', 'bottom', '开始', 'left');
    await fillEdgeButtonName(designWin, '驳回');
    await expect(canvas.locator('.lf-edge')).toHaveCount(5);

    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('开始四向入线流程');

    interface SavedEdge {
      id: string;
      sourceNodeId: string;
      targetNodeId: string;
      sourceAnchor?: string;
      targetAnchor?: string;
      button?: { name: string };
    }
    interface SavedFlow {
      id: number;
      name: string;
      definition: { nodes: Array<{ id: string; type: string; name: string }>; edges: SavedEdge[] };
    }
    const savedFlows = await apiGetList<SavedFlow>(request, token, '/api/flows');
    const saved = savedFlows.find((flow) => flow.name === '开始四向入线流程')!;
    const nodeByName = new Map(saved.definition.nodes.map((node) => [node.name, node]));
    const edgesOf = (sourceName: string) =>
      saved.definition.edges.filter((edge) => edge.sourceNodeId === nodeByName.get(sourceName)!.id);
    const startOut = edgesOf('开始');
    expect(startOut).toHaveLength(1);
    expect(startOut[0]).toMatchObject({
      targetNodeId: nodeByName.get('审批')!.id,
      sourceAnchor: 'bottom',
      targetAnchor: 'left',
    });
    const approvalOut = edgesOf('审批');
    expect(approvalOut.find((edge) => edge.targetNodeId === nodeByName.get('审批2')!.id)).toMatchObject({
      sourceAnchor: 'bottom',
      targetAnchor: 'top',
      button: { name: '同意' },
    });
    expect(approvalOut.find((edge) => edge.targetNodeId === nodeByName.get('开始')!.id)).toMatchObject({
      sourceAnchor: 'top',
      targetAnchor: 'top',
      button: { name: '退回发起人' },
    });
    const approval2Out = edgesOf('审批2');
    expect(approval2Out.find((edge) => edge.targetNodeId === nodeByName.get('结束')!.id)).toMatchObject({
      sourceAnchor: 'right',
      targetAnchor: 'left',
      button: { name: '通过' },
    });
    expect(approval2Out.find((edge) => edge.targetNodeId === nodeByName.get('开始')!.id)).toMatchObject({
      sourceAnchor: 'bottom',
      targetAnchor: 'left',
      button: { name: '驳回' },
    });

    // 重新打开：五条连线的出线/入线端点位置与保存前一致（开始节点下侧出线、上侧/左侧入线）
    await designWin
      .getByTestId('flow-table')
      .locator('.el-table__row')
      .filter({ hasText: '开始四向入线流程' })
      .getByTestId('flow-edit-btn')
      .click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await expect(canvas.locator('.lf-edge')).toHaveCount(5);
    const boxes = {
      start: await shapeBox(canvas, '开始'),
      approval: await shapeBox(canvas, '审批'),
      approval2: await shapeBox(canvas, '审批2'),
      end: await shapeBox(canvas, '结束'),
    };
    const edges = await readEdgeEndpoints(canvas);
    expect(edges).toHaveLength(5);
    expect(
      findEdge(edges, boxes.start, { u: 0.5, v: 1 }, boxes.approval, { u: 0, v: 0.5 }),
      '开始下侧 → 审批左侧',
    ).toBeDefined();
    expect(
      findEdge(edges, boxes.approval, { u: 0.5, v: 1 }, boxes.approval2, { u: 0.5, v: 0 }),
      '审批下侧 → 审批2上侧',
    ).toBeDefined();
    expect(
      findEdge(edges, boxes.approval2, { u: 1, v: 0.5 }, boxes.end, { u: 0, v: 0.5 }),
      '审批2右侧 → 结束左侧',
    ).toBeDefined();
    expect(
      findEdge(edges, boxes.approval, { u: 0.5, v: 0 }, boxes.start, { u: 0.5, v: 0 }),
      '审批上侧 → 开始上侧',
    ).toBeDefined();
    expect(
      findEdge(edges, boxes.approval2, { u: 0.5, v: 1 }, boxes.start, { u: 0, v: 0.5 }),
      '审批2下侧 → 开始左侧',
    ).toBeDefined();
  });

  test('旧流程定义（无锚点字段）按就近锚点回退显示，保存后不写入锚点字段', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token, adminId } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '旧锚点表单',
      tableName: 'e2e_flow_edge_anchors_legacy',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    // 纵向布局：审批一(300,100) → 审批二(300,280) 无锚点字段，就近回退为 审批一下侧 → 审批二上侧
    const created = (await apiPost(request, token, '/api/flows', {
      name: '旧无锚点流程',
      formId: form.id,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 100 },
          {
            id: 'a1',
            type: 'approval',
            name: '审批一',
            x: 300,
            y: 100,
            approver: { type: 'user', userIds: [adminId] },
          },
          {
            id: 'a2',
            type: 'approval',
            name: '审批二',
            x: 300,
            y: 280,
            approver: { type: 'user', userIds: [adminId] },
          },
          { id: 'end', type: 'end', name: '结束', x: 520, y: 280 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'a1' },
          { id: 'e2', sourceNodeId: 'a1', targetNodeId: 'a2', button: { name: '同意' } },
          { id: 'e3', sourceNodeId: 'a2', targetNodeId: 'end', button: { name: '通过' } },
        ],
      },
    })) as { id: number };
    expect(created.id).toBeGreaterThan(0);

    await loginAsAdmin(page);
    const designWin = await openFlowDesignWindow(page);
    await designWin
      .getByTestId('flow-table')
      .locator('.el-table__row')
      .filter({ hasText: '旧无锚点流程' })
      .getByTestId('flow-edit-btn')
      .click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    const canvas = designWin.getByTestId('flow-canvas');
    await expect(canvas.locator('.lf-edge')).toHaveCount(3);

    const readFallbackLayout = async () => {
      const boxes = {
        start: await shapeBox(canvas, '开始'),
        a1: await shapeBox(canvas, '审批一'),
        a2: await shapeBox(canvas, '审批二'),
        end: await shapeBox(canvas, '结束'),
      };
      const edges = await readEdgeEndpoints(canvas);
      expect(edges).toHaveLength(3);
      expect(
        findEdge(edges, boxes.start, { u: 1, v: 0.5 }, boxes.a1, { u: 0, v: 0.5 }),
        '开始右侧 → 审批一左侧',
      ).toBeDefined();
      expect(
        findEdge(edges, boxes.a1, { u: 0.5, v: 1 }, boxes.a2, { u: 0.5, v: 0 }),
        '审批一下侧 → 审批二上侧（就近锚点回退）',
      ).toBeDefined();
      expect(
        findEdge(edges, boxes.a2, { u: 1, v: 0.5 }, boxes.end, { u: 0, v: 0.5 }),
        '审批二右侧 → 结束左侧',
      ).toBeDefined();
    };
    await readFallbackLayout();

    // 原样保存：旧定义边不写入锚点字段（保持缺省兼容，不强制迁移）
    await designWin.getByTestId('flow-save-btn').click();
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('旧无锚点流程');
    const savedFlows = await apiGetList<{ name: string; definition: { edges: Array<Record<string, unknown>> } }>(
      request,
      token,
      '/api/flows',
    );
    const saved = savedFlows.find((flow) => flow.name === '旧无锚点流程')!;
    expect(saved.definition.edges).toHaveLength(3);
    for (const edge of saved.definition.edges) {
      expect('sourceAnchor' in edge).toBe(false);
      expect('targetAnchor' in edge).toBe(false);
    }

    // 再次打开仍按就近锚点回退显示
    await designWin
      .getByTestId('flow-table')
      .locator('.el-table__row')
      .filter({ hasText: '旧无锚点流程' })
      .getByTestId('flow-edit-btn')
      .click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await expect(canvas.locator('.lf-edge')).toHaveCount(3);
    await readFallbackLayout();
  });
});
