import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiPost,
  buttonDefinitionByCode,
  cleanupTestData,
  loginAsAdmin,
  openRuntimeMenu,
  windowFor,
} from '../helpers';

/**
 * 票 #95（v5-G1 F7）：表单按钮与审批连线按钮「空 icon = 真无图标」。
 * - 表单按钮（底部按钮配置 + 布局按钮节点）未显式配 icon 时渲染纯文字，不回退按钮定义目录图标；
 * - 审批连线按钮（工作台流程详情抽屉审批按钮组）未显式配 icon 时渲染纯文字；
 * - 显式配置的图标仍正常渲染（防回归）。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, flows: true, forms: true });
});

interface CatalogButton {
  id: number;
  code: string;
  name: string;
  icon: string | null;
}

/** 打开工作台窗口并最大化 */
async function openWorkbench(page: Page): Promise<Locator> {
  await page.getByTestId('desktop-icon-flow-center').dblclick();
  const center = windowFor(page, 'flow-center');
  await expect(center.getByTestId('flow-center-view')).toBeVisible();
  await center.getByTestId('window-maximize').click();
  await expect(center.getByTestId('flow-todo-table')).toBeVisible();
  return center;
}

/** 在待办列表点击「处理」打开流程详情抽屉 */
async function openTodoDrawer(page: Page, center: Locator): Promise<Locator> {
  const todoTable = center.getByTestId('flow-todo-table');
  await expect(todoTable.getByTestId('flow-todo-handle-btn').first()).toBeVisible();
  await todoTable.getByTestId('flow-todo-handle-btn').first().click();
  const drawer = page.getByTestId('flow-detail');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('flow-approve-panel')).toBeVisible();
  return drawer;
}

test.describe('表单按钮与审批连线按钮空 icon = 真无图标（#95 F7）', () => {
  test('表单按钮未显式配 icon 时渲染纯文字（不回退按钮定义目录图标），显式配置的图标仍渲染', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const saveDef = await buttonDefinitionByCode<CatalogButton>(request, token, 'action:save');
    const saveDraftDef = await buttonDefinitionByCode<CatalogButton>(request, token, 'action:saveDraft');
    const submitDef = await buttonDefinitionByCode<CatalogButton>(request, token, 'action:submit');
    // 标准按钮定义自带图标：用于验证运行时不回退
    expect(saveDef.icon, 'action:save 定义应自带图标').toBeTruthy();
    expect(saveDraftDef.icon, 'action:saveDraft 定义应自带图标').toBeTruthy();

    const form = (await apiPost(request, token, '/api/forms', {
      name: '无图标按钮表单',
      tableName: 'e2e_t95_form_no_icon',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
      layout: [
        { type: 'field', name: 'title' },
        {
          type: 'button',
          buttonId: saveDraftDef.id,
          label: '保存草稿按钮',
          icon: '',
          buttonStyle: 'default',
          position: 'formFooter',
        },
        {
          type: 'button',
          buttonId: submitDef.id,
          label: '带图标按钮',
          icon: 'Star',
          buttonStyle: 'primary',
          position: 'formFooter',
        },
      ],
      buttons: [{ buttonId: saveDef.id, label: '', icon: '', visible: true, sort: 10 }],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '无图标按钮',
      icon: '🧪',
      sort: 951,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    await loginAsAdmin(page);
    const runtimeWin = await openRuntimeMenu(page, menu.id);

    // 底部按钮配置（form.buttons 引用标准按钮定义，未显式配 icon）→ 纯文字
    const saveEntry = runtimeWin.getByTestId('runtime-submit');
    await expect(saveEntry).toBeVisible();
    await expect(saveEntry.locator('.runtime-button-icon')).toHaveCount(0);
    await expect(saveEntry).toContainText('保存');

    // 布局按钮节点（未显式配 icon）→ 纯文字
    const draftButton = runtimeWin.getByTestId('runtime-button-action:saveDraft');
    await expect(draftButton).toBeVisible();
    await expect(draftButton.locator('.runtime-button-icon')).toHaveCount(0);
    await expect(draftButton).toContainText('保存草稿按钮');

    // 显式配置的图标仍渲染
    const iconButton = runtimeWin.getByTestId('runtime-button-action:submit');
    await expect(iconButton).toBeVisible();
    await expect(iconButton.locator('.runtime-button-icon')).toHaveCount(1);
  });

  test('审批连线按钮未显式配 icon 时渲染纯文字，显式配置的图标仍渲染', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token, adminId } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '审批无图标表单',
      tableName: 'e2e_t95_flow_no_icon',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    const flow = (await apiPost(request, token, '/api/flows', {
      name: '无图标审批流程',
      formId: form.id,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '部门审批',
            x: 320,
            y: 160,
            approver: { type: 'user', userIds: [adminId] },
          },
          {
            id: 'approve_2',
            type: 'approval',
            name: '总监审批',
            x: 540,
            y: 160,
            approver: { type: 'user', userIds: [adminId] },
          },
          { id: 'end', type: 'end', name: '结束', x: 760, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
          {
            id: 'e3',
            sourceNodeId: 'approve_1',
            targetNodeId: 'approve_2',
            button: { name: '转总监审批', icon: 'Star' },
          },
          { id: 'e4', sourceNodeId: 'approve_2', targetNodeId: 'end', button: { name: '同意' } },
        ],
      },
    })) as { id: number };

    const record = (await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '无图标审批单',
    })) as { id: number };
    await apiPost(request, token, '/api/flows/submit', { formId: form.id, recordId: record.id, flowId: flow.id });

    await loginAsAdmin(page);
    const center = await openWorkbench(page);
    const drawer = await openTodoDrawer(page, center);

    const actionButtons = drawer.getByTestId('flow-action-buttons').locator('button');
    await expect(actionButtons).toHaveCount(2);

    // 未显式配 icon 的连线按钮 → 纯文字
    const plainButton = actionButtons.filter({ hasText: '同意' });
    await expect(plainButton).toHaveCount(1);
    await expect(plainButton.locator('.btn-icon')).toHaveCount(0);

    // 显式配置 icon 的连线按钮仍渲染图标
    const iconButton = actionButtons.filter({ hasText: '转总监审批' });
    await expect(iconButton).toHaveCount(1);
    await expect(iconButton.locator('.btn-icon')).toHaveCount(1);
  });
});
