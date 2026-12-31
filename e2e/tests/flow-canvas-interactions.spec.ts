import { expect, test, type Locator } from '@playwright/test';
import {
  adminSession,
  apiGetList,
  apiPost,
  cleanupTestData,
  connectFlowNodes,
  connectFlowNodesByAnchor,
  fillEdgeButtonName,
  flowNode,
  loginAsAdmin,
  openFlowDesignWindow,
  pickFrom,
  pickRemoteUserSelect,
} from '../helpers';

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, menus: true, views: true, flows: true, forms: true });
});

/** 打开最大化的新建流程设计器（仅前端未保存状态操作，不污染测试库） */
async function openFreshDesigner(page: Parameters<typeof loginAsAdmin>[0]): Promise<Locator> {
  await loginAsAdmin(page);
  const designWin = await openFlowDesignWindow(page);
  await designWin.getByTestId('window-maximize').click();
  await designWin.getByTestId('flow-create-btn').click();
  await expect(designWin.getByTestId('flow-designer')).toBeVisible();
  return designWin;
}

test.describe('流程设计器去连线模式与画布交互（Seam B）', () => {
  test('移除「连线」模式按钮；真实鼠标拖拽调色板审批节点落画布秒级完成且选中显示配置', async ({ page }) => {
    const designWin = await openFreshDesigner(page);
    await expect(designWin.getByTestId('flow-palette-edge')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-palette-start')).toBeVisible();
    await expect(designWin.getByTestId('flow-palette-approval')).toBeVisible();
    await expect(designWin.getByTestId('flow-palette-end')).toBeVisible();
    await expect(designWin.getByTestId('flow-delete-selected-btn')).toBeVisible();

    const canvas = designWin.getByTestId('flow-canvas');
    await expect(canvas.locator('[data-testid="flow-node"]')).toHaveCount(0);

    // 页面内监听 drop → MutationObserver 观察到新审批节点渲染的真实主线程耗时
    await page.evaluate(() => {
      const state = { dropAt: 0, renderMs: -1 };
      (window as unknown as { __flowDrop: typeof state }).__flowDrop = state;
      document.addEventListener(
        'drop',
        () => {
          state.dropAt = performance.now();
        },
        { capture: true, once: true },
      );
      const observer = new MutationObserver(() => {
        if (state.dropAt > 0 && document.querySelector('[data-testid="flow-node"][data-node-type="approval"]')) {
          state.renderMs = performance.now() - state.dropAt;
          observer.disconnect();
        }
      });
      const canvasEl = document.querySelector('[data-testid="flow-canvas"]');
      if (canvasEl) observer.observe(canvasEl, { childList: true, subtree: true });
    });

    const paletteItem = designWin.getByTestId('flow-palette-approval');
    const fromBox = (await paletteItem.boundingBox())!;
    const canvasBox = (await canvas.boundingBox())!;
    const startX = fromBox.x + fromBox.width / 2;
    const startY = fromBox.y + fromBox.height / 2;
    const dropX = canvasBox.x + canvasBox.width * 0.62;
    const dropY = canvasBox.y + canvasBox.height * 0.58;

    const wallStart = Date.now();
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + (dropX - startX) * 0.4, startY + (dropY - startY) * 0.4, { steps: 8 });
    await page.mouse.move(dropX, dropY, { steps: 10 });
    await page.mouse.move(dropX + 3, dropY + 2, { steps: 3 });
    await page.mouse.up();
    const wallElapsed = Date.now() - wallStart;

    const approvalNodes = canvas.locator('[data-testid="flow-node"][data-node-type="approval"]');
    await expect(approvalNodes).toHaveCount(1);
    // 落点添加后自动选中：右侧显示审批配置
    await expect(designWin.getByTestId('flow-approver-select')).toBeVisible();
    const optionDomCount = await page.locator('option, .el-select-dropdown__item').count();
    expect(optionDomCount).toBeLessThan(300);

    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as { __flowDrop: { renderMs: number } }).__flowDrop.renderMs),
      )
      .toBeGreaterThanOrEqual(0);
    const dropRenderMs = await page.evaluate(
      () => (window as unknown as { __flowDrop: { renderMs: number } }).__flowDrop.renderMs,
    );
    expect(dropRenderMs, `drop→新节点渲染耗时 ${dropRenderMs.toFixed(1)}ms`).toBeLessThan(2000);
    expect(wallElapsed).toBeLessThan(4000);
    console.log(
      `[票70] 调色板拖入审批节点：drop→渲染 ${dropRenderMs.toFixed(1)}ms，Playwright 拖拽总耗时 ${wallElapsed}ms`,
    );
  });

  test('锚点拖拽连线生成出线并显示按钮名；Delete 删除连线、Delete/Backspace 删除审批节点连带边', async ({ page }) => {
    const designWin = await openFreshDesigner(page);
    const canvas = designWin.getByTestId('flow-canvas');
    await designWin.getByTestId('flow-palette-start').click();
    await designWin.getByTestId('flow-palette-approval').click();
    await designWin.getByTestId('flow-palette-end').click();
    const edges = canvas.locator('.lf-edge');
    await expect(edges).toHaveCount(0);

    // 开始 → 审批（开始出线自动选中，右侧无按钮名称输入框）
    await connectFlowNodesByAnchor(designWin, '开始', '审批');
    await expect(designWin.getByTestId('flow-edge-button-name')).toHaveCount(0);

    // 审批 → 结束（审批出线自动选中，可直接编辑按钮名并同步显示到画布线上）
    await connectFlowNodesByAnchor(designWin, '审批', '结束');
    await expect(designWin.getByTestId('flow-edge-button-name')).toBeVisible();
    const buttonInput = designWin.getByTestId('flow-edge-button-name');
    await buttonInput.fill('同意');
    await buttonInput.press('Tab');
    await expect(canvas.locator('.lf-edge .lf-element-text', { hasText: '同意' })).toBeVisible();

    // 键盘 Delete 删除选中连线：先点击节点清空选边，再点击连线选中后按 Delete
    await flowNode(canvas, '审批').click();
    await expect(designWin.getByTestId('flow-edge-button-name')).toHaveCount(0);
    await canvas.locator('.lf-edge', { hasText: '同意' }).locator('.lf-element-text').click({ force: true });
    await expect(designWin.getByTestId('flow-edge-button-name')).toBeVisible();
    await page.keyboard.press('Delete');
    await expect(edges).toHaveCount(1);
    await expect(designWin.getByTestId('flow-edge-button-name')).toHaveCount(0);

    // 审批节点与开始、结束均有连线时按 Delete：连带其相连边删除，右侧节点面板清空
    await connectFlowNodesByAnchor(designWin, '审批', '结束');
    await expect(edges).toHaveCount(2);
    await flowNode(canvas, '审批').click();
    await expect(designWin.getByTestId('flow-approver-select')).toBeVisible();
    await page.keyboard.press('Delete');
    await expect(canvas.locator('[data-testid="flow-node"]')).toHaveCount(2);
    await expect(flowNode(canvas, '审批')).toHaveCount(0);
    await expect(edges).toHaveCount(0);
    await expect(designWin.getByTestId('flow-approver-select')).toHaveCount(0);

    // 再建一个审批节点连好出线，按 Backspace 同样删除节点及相连边
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(canvas.locator('[data-testid="flow-node"]')).toHaveCount(3);
    await connectFlowNodesByAnchor(designWin, '开始', '审批');
    await expect(edges).toHaveCount(1);
    await flowNode(canvas, '审批').click();
    await page.keyboard.press('Backspace');
    await expect(canvas.locator('[data-testid="flow-node"]')).toHaveCount(2);
    await expect(flowNode(canvas, '审批')).toHaveCount(0);
    await expect(edges).toHaveCount(0);
  });

  test('输入框内 Backspace/Delete 只删字符不删节点；切回列表标签或最小化窗口后 Delete/Backspace 不误删后台画布', async ({
    page,
  }) => {
    const designWin = await openFreshDesigner(page);
    const canvas = designWin.getByTestId('flow-canvas');
    const nodes = canvas.locator('[data-testid="flow-node"]');
    const approvalNodes = canvas.locator('[data-testid="flow-node"][data-node-type="approval"]');
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(nodes).toHaveCount(1);

    // 输入框保护：选中审批节点后聚焦节点名称输入框，Backspace 只删文字、Delete 也不删节点
    const nameInput = designWin.getByTestId('flow-node-name-input');
    await nameInput.click();
    await nameInput.press('End');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await expect(nameInput).toHaveValue('');
    await nameInput.fill('甲乙');
    await nameInput.press('Home');
    await page.keyboard.press('Delete');
    await expect(nodes).toHaveCount(1);
    await expect(approvalNodes).toHaveCount(1);

    // 让输入框失焦并重新选中节点（pointerInsideDesigner=true）
    await approvalNodes.click();
    await expect(designWin.getByTestId('flow-approver-select')).toBeVisible();

    // 切到窗口根标签（设计器子标签 v-show 隐藏）后按 Delete / Backspace，后台节点不得被删
    await designWin.getByTestId('window-tab-root').click();
    await expect(designWin.getByTestId('flow-designer')).toBeHidden();
    await page.keyboard.press('Delete');
    await page.keyboard.press('Backspace');
    await designWin.getByTestId('window-tab').filter({ hasText: '新建流程' }).click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await expect(nodes).toHaveCount(1);

    // 最小化流程设计窗口后按 Delete，恢复窗口后节点仍在
    await approvalNodes.click();
    await designWin.getByTestId('window-minimize').click();
    await expect(designWin).toBeHidden();
    await page.keyboard.press('Delete');
    await page.keyboard.press('Backspace');
    await page.getByTestId('taskbar-item').filter({ hasText: '流程设计' }).click();
    await expect(designWin).toBeVisible();
    await expect(nodes).toHaveCount(1);
  });

  test('另一 .app-window 浮层被置前但本窗口未隐藏时 Delete 不删后台节点，恢复顶层后正常删除', async ({ page }) => {
    const designWin = await openFreshDesigner(page);
    const canvas = designWin.getByTestId('flow-canvas');
    const nodes = canvas.locator('[data-testid="flow-node"]');
    await designWin.getByTestId('flow-palette-approval').click();
    await expect(nodes).toHaveCount(1);

    await canvas.locator('[data-testid="flow-node"]').click();
    await expect(designWin.getByTestId('flow-approver-select')).toBeVisible();

    // 模拟另一个窗口被代码激活置前（更高 z-index 且仍可见），本设计器窗口保持 display 非 none
    await page.evaluate(() => {
      const winEls = Array.from(document.querySelectorAll<HTMLElement>('.app-window'));
      const maxZ = Math.max(0, ...winEls.map((el) => Number.parseInt(getComputedStyle(el).zIndex || '0', 10) || 0));
      const overlay = document.createElement('div');
      overlay.className = 'app-window';
      overlay.id = 'e2e-foreground-window-sim';
      overlay.style.position = 'fixed';
      overlay.style.left = '24px';
      overlay.style.top = '24px';
      overlay.style.width = '160px';
      overlay.style.height = '100px';
      overlay.style.zIndex = String(maxZ + 100);
      overlay.style.pointerEvents = 'none';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = '模拟前台窗口';
      overlay.appendChild(btn);
      document.body.appendChild(overlay);
    });
    await expect(page.locator('#e2e-foreground-window-sim')).toBeVisible();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();

    await page.keyboard.press('Delete');
    await page.keyboard.press('Backspace');
    await expect(nodes).toHaveCount(1);

    // 移除前台模拟浮层后设计器恢复最顶层，选中节点按 Delete 正常删除
    await page.evaluate(() => document.getElementById('e2e-foreground-window-sim')?.remove());
    await expect(page.locator('#e2e-foreground-window-sim')).toHaveCount(0);
    await canvas.locator('[data-testid="flow-node"]').click();
    await expect(designWin.getByTestId('flow-approver-select')).toBeVisible();
    await page.keyboard.press('Delete');
    await expect(nodes).toHaveCount(0);
  });

  test('鼠标滚轮缩放画布（0.5–2.0 上下限）', async ({ page }) => {
    const designWin = await openFreshDesigner(page);
    const canvas = designWin.getByTestId('flow-canvas');
    const readScale = () =>
      page.evaluate(() => {
        const el = document.querySelector('[data-testid="flow-canvas"] [transform]');
        const match = /matrix\(([\d.]+)/.exec(el?.getAttribute('transform') ?? '');
        return match ? Number(match[1]) : 1;
      });

    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const initial = await readScale();
    await page.mouse.wheel(0, -200);
    await expect.poll(readScale).toBeGreaterThan(initial);
    const zoomedIn = await readScale();

    await page.mouse.wheel(0, 200);
    await expect.poll(readScale).toBeLessThan(zoomedIn);

    // 连续放大/缩小不超出 0.5–2.0 上下限（LogicFlow 以 0.04 为步进，到达边界前一步停止）
    for (let i = 0; i < 40; i += 1) await page.mouse.wheel(0, -200);
    await expect.poll(readScale).toBeLessThanOrEqual(2);
    await expect.poll(readScale).toBeGreaterThan(1.95);
    for (let i = 0; i < 80; i += 1) await page.mouse.wheel(0, 200);
    await expect.poll(readScale).toBeGreaterThanOrEqual(0.5);
    await expect.poll(readScale).toBeLessThan(0.55);
  });

  test('全部连线可配置画布颜色（色板/自定义/恢复默认），保存进 DSL 并渲染到画布与箭头', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '连线配色表单',
      tableName: 'e2e_flow_edge_color',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };

    await loginAsAdmin(page);
    const designWin = await openFlowDesignWindow(page);
    await designWin.getByTestId('flow-create-btn').click();
    await expect(designWin.getByTestId('flow-designer')).toBeVisible();
    await designWin.getByTestId('flow-name-input').fill('连线配色流程');
    await pickFrom(page, designWin.getByTestId('flow-form-select'), form.name);

    const canvas = designWin.getByTestId('flow-canvas');
    await designWin.getByTestId('flow-palette-start').click();
    await designWin.getByTestId('flow-palette-approval').click();
    await pickRemoteUserSelect(page, designWin.getByTestId('flow-approver-select'), ['超级管理员'], {
      multiple: true,
    });
    await designWin.getByTestId('flow-palette-end').click();

    // 开始出线（非审批出线）也可配色
    await connectFlowNodes(designWin, '开始', '审批');
    const firstSwatch = designWin.locator('.edge-color-swatch').first();
    await expect(firstSwatch).toBeVisible();
    const chosenColor = (await firstSwatch.getAttribute('title'))!.toUpperCase();
    await firstSwatch.click();
    await expect(canvas.locator('.lf-edge polyline').first()).toHaveAttribute('stroke', chosenColor);

    await connectFlowNodes(designWin, '审批', '结束');
    await fillEdgeButtonName(designWin, '同意');
    await designWin.locator('.edge-color-swatch').nth(2).click();
    const secondColor = (await designWin.locator('.edge-color-swatch').nth(2).getAttribute('title'))!.toUpperCase();
    await expect(canvas.locator('.lf-edge polyline').nth(1)).toHaveAttribute('stroke', secondColor);

    const createdFlow = page.waitForResponse(
      (resp) =>
        new URL(resp.url()).pathname === '/api/flows' && resp.request().method() === 'POST' && resp.status() < 400,
    );
    await designWin.getByTestId('flow-save-btn').click();
    await createdFlow;
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    await expect(designWin.getByTestId('flow-table')).toContainText('连线配色流程');

    const savedFlows = await apiGetList<{
      name: string;
      definition: { edges: Array<{ id: string; color?: string }> };
    }>(request, token, '/api/flows');
    const saved = savedFlows.find((flow) => flow.name === '连线配色流程')!;
    const colors = saved.definition.edges.map((edge) => edge.color);
    expect(colors).toHaveLength(2);
    expect(colors).toContain(chosenColor);
    expect(colors).toContain(secondColor);

    // 恢复默认：画布描边回到主题色且 DSL 不再保存 color
    await designWin
      .getByTestId('flow-table')
      .locator('.el-table__row')
      .filter({ hasText: '连线配色流程' })
      .getByTestId('flow-edit-btn')
      .click();
    await canvas.locator('.lf-edge').filter({ hasText: '同意' }).locator('.lf-element-text').click({ force: true });
    await designWin.getByTestId('flow-edge-color-clear').click();
    await expect(canvas.locator('.lf-edge polyline').nth(1)).not.toHaveAttribute('stroke', secondColor);
    const updatedFlow = page.waitForResponse(
      (resp) =>
        /^\/api\/flows\/\d+$/.test(new URL(resp.url()).pathname) &&
        resp.request().method() === 'PUT' &&
        resp.status() < 400,
    );
    await designWin.getByTestId('flow-save-btn').click();
    await updatedFlow;
    await expect(designWin.getByTestId('flow-designer-error')).toHaveCount(0);
    const updatedFlows = await apiGetList<{
      name: string;
      definition: { edges: Array<{ id: string; color?: string }> };
    }>(request, token, '/api/flows');
    const updated = updatedFlows.find((flow) => flow.name === '连线配色流程')!;
    expect(updated.definition.edges.filter((edge) => edge.color).map((edge) => edge.color)).toEqual([chosenColor]);
  });
});
