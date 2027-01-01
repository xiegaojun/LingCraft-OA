import { expect, test, type APIRequestContext, type Locator } from '@playwright/test';
import { adminSession, apiGet, apiPost, cleanupTestData, loginAsAdmin, openWindowByIcon } from '../helpers';

function deptNodes(win: Locator): Locator {
  return win.locator('[data-testid="org-tree"] .dept-node');
}

interface DeptTreeItem {
  id: number;
  name: string;
  parentId: number | null;
  sort: number;
  userCount: number;
  dataPermission: boolean;
  children: DeptTreeItem[];
}

async function fetchDeptTreeViaApi(request: APIRequestContext, token: string): Promise<DeptTreeItem[]> {
  return (await apiGet(request, token, '/api/depts/tree')) as DeptTreeItem[];
}

function findDept(nodes: DeptTreeItem[], name: string): DeptTreeItem | null {
  for (const node of nodes) {
    if (node.name === name) {
      return node;
    }
    const found = findDept(node.children ?? [], name);
    if (found) {
      return found;
    }
  }
  return null;
}

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, depts: true });
});

test.describe('组织架构数据权限卡片（方案 B）与部门树标识（票 #132，Seam B）', () => {
  test('编辑部门：卡片展示、开关即时反馈、保存回显与树节点「仅本人」标识出现/消失', async ({ page, request }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    const tree = await fetchDeptTreeViaApi(request, token);
    const root = tree.find((node) => node.name === '总部')!;
    const dept = (await apiPost(request, token, '/api/depts', {
      name: '数据权限研发部',
      parentId: root.id,
      sort: 10,
    })) as { id: number };
    await apiPost(request, token, '/api/depts', {
      name: '数据权限前端组',
      parentId: dept.id,
      sort: 10,
    });
    for (const [username, name] of [
      ['dp-org-a', '直属成员甲'],
      ['dp-org-b', '直属成员乙'],
    ]) {
      await apiPost(request, token, '/api/users', {
        username,
        name,
        password: 'dp-org-pass-1',
        deptIds: [dept.id],
        primaryDeptId: dept.id,
      });
    }

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'org-manage');
    await expect(win.getByTestId('org-manage-page')).toBeVisible();
    const deptNode = deptNodes(win).filter({ hasText: '数据权限研发部' });
    const childNode = deptNodes(win).filter({ hasText: '数据权限前端组' });
    const rootNode = deptNodes(win).filter({ hasText: '总部' }).first();
    await expect(deptNode).toContainText('用户：2');
    await expect(deptNode.getByTestId('dept-node-dp-tag')).toHaveCount(0);
    await expect(rootNode).toContainText('用户：1');
    await expect(rootNode.getByTestId('dept-node-dp-tag')).toHaveCount(0);

    // 编辑弹窗：数据权限卡片位于负责人下方，编辑已有部门展示直属成员人数，默认未开启
    await deptNode.getByTestId('org-node-edit').click();
    await expect(page.getByTestId('org-form')).toBeVisible();
    const card = page.getByTestId('dept-dp-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('数据权限');
    await expect(card).toContainText('部门级限制性开关');
    const statusTag = card.getByTestId('dept-dp-status-tag');
    const dpSwitch = card.getByTestId('dept-dp-switch');
    const count = card.getByTestId('dept-dp-count');
    await expect(statusTag).toHaveText('未开启');
    await expect(dpSwitch).not.toHaveClass(/is-checked/);
    await expect(card).toContainText('仅作用于本部门直属成员（含兼任成员），不含下级子部门');
    await expect(count).toHaveText('当前直属成员 2 人，开启后即时生效');
    await expect(card).toContainText('负责人若非直属成员不自动纳入；超管 admin 始终豁免；看板统计不受影响');
    const leaderBox = await page.getByTestId('org-form-leader').boundingBox();
    const cardBox = await card.boundingBox();
    expect(leaderBox && cardBox && cardBox.y > leaderBox.y).toBeTruthy();
    const colorOff = await count.evaluate((el) => getComputedStyle(el).color);
    const weightOff = await count.evaluate((el) => getComputedStyle(el).fontWeight);

    // 开关切换：状态 tag 与人数强调态即时变化，可反复切换
    await dpSwitch.click();
    await expect(statusTag).toHaveText('已开启');
    await expect(dpSwitch).toHaveClass(/is-checked/);
    await expect.poll(() => count.evaluate((el) => getComputedStyle(el).fontWeight)).not.toBe(weightOff);
    await expect.poll(() => count.evaluate((el) => getComputedStyle(el).color)).not.toBe(colorOff);
    await dpSwitch.click();
    await expect(statusTag).toHaveText('未开启');
    await expect(dpSwitch).not.toHaveClass(/is-checked/);
    await expect.poll(() => count.evaluate((el) => getComputedStyle(el).fontWeight)).toBe(weightOff);

    // 开启保存：部门树节点（仅本部门）在「用户：N」旁显示「仅本人」tag，子部门不显示
    await dpSwitch.click();
    await page.getByTestId('org-form-submit').click();
    await expect(page.getByTestId('org-form')).toBeHidden();
    const dpTag = deptNode.getByTestId('dept-node-dp-tag');
    await expect(dpTag).toHaveText('仅本人');
    await expect(childNode.getByTestId('dept-node-dp-tag')).toHaveCount(0);
    await expect
      .poll(async () => findDept(await fetchDeptTreeViaApi(request, token), '数据权限研发部')?.dataPermission)
      .toBe(true);
    await expect
      .poll(async () => findDept(await fetchDeptTreeViaApi(request, token), '数据权限前端组')?.dataPermission)
      .toBe(false);

    // 重新打开回显最新状态；关闭保存后树标识消失并恢复未开启
    await deptNode.getByTestId('org-node-edit').click();
    await expect(card).toBeVisible();
    await expect(statusTag).toHaveText('已开启');
    await expect(page.getByTestId('dept-dp-switch')).toHaveClass(/is-checked/);
    await page.getByTestId('dept-dp-switch').click();
    await expect(statusTag).toHaveText('未开启');
    await page.getByTestId('org-form-submit').click();
    await expect(page.getByTestId('org-form')).toBeHidden();
    await expect(deptNode.getByTestId('dept-node-dp-tag')).toHaveCount(0);
    await expect
      .poll(async () => findDept(await fetchDeptTreeViaApi(request, token), '数据权限研发部')?.dataPermission)
      .toBe(false);

    await deptNode.getByTestId('org-node-edit').click();
    await expect(statusTag).toHaveText('未开启');
    await expect(page.getByTestId('dept-dp-switch')).not.toHaveClass(/is-checked/);
    await page.getByTestId('org-form-cancel').click();
    await expect(page.getByTestId('org-form')).toBeHidden();
    await win.getByTestId('window-close').click();
    await expect(win).toBeHidden();
  });

  test('新增部门：默认关闭、0 人直属成员文案、可开启保存并在树中显示标识', async ({ page, request }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'org-manage');
    await expect(win.getByTestId('org-manage-page')).toBeVisible();

    await win.getByTestId('org-create-btn').click();
    await expect(page.getByTestId('org-form')).toBeVisible();
    const card = page.getByTestId('dept-dp-card');
    await expect(card).toBeVisible();
    const statusTag = card.getByTestId('dept-dp-status-tag');
    const dpSwitch = card.getByTestId('dept-dp-switch');
    await expect(statusTag).toHaveText('未开启');
    await expect(dpSwitch).not.toHaveClass(/is-checked/);
    await expect(card.getByTestId('dept-dp-count')).toHaveText('当前直属成员 0 人，保存部门后开启即时生效');

    await page.getByTestId('org-form-name').fill('数据权限新部门');
    await dpSwitch.click();
    await expect(statusTag).toHaveText('已开启');
    await expect(dpSwitch).toHaveClass(/is-checked/);
    await page.getByTestId('org-form-submit').click();
    await expect(page.getByTestId('org-form')).toBeHidden();

    const createdNode = deptNodes(win).filter({ hasText: '数据权限新部门' });
    await expect(createdNode).toContainText('用户：0');
    await expect(createdNode.getByTestId('dept-node-dp-tag')).toHaveText('仅本人');
    await expect
      .poll(async () => findDept(await fetchDeptTreeViaApi(request, token), '数据权限新部门')?.dataPermission)
      .toBe(true);

    // 回显最新 dataPermission 与编辑态文案（保存后即时生效）
    await createdNode.getByTestId('org-node-edit').click();
    await expect(card).toBeVisible();
    await expect(statusTag).toHaveText('已开启');
    await expect(page.getByTestId('dept-dp-switch')).toHaveClass(/is-checked/);
    await expect(card.getByTestId('dept-dp-count')).toHaveText('当前直属成员 0 人，开启后即时生效');
    await page.getByTestId('dept-dp-switch').click();
    await expect(statusTag).toHaveText('未开启');
    await page.getByTestId('org-form-submit').click();
    await expect(page.getByTestId('org-form')).toBeHidden();
    await expect(createdNode.getByTestId('dept-node-dp-tag')).toHaveCount(0);
    await expect
      .poll(async () => findDept(await fetchDeptTreeViaApi(request, token), '数据权限新部门')?.dataPermission)
      .toBe(false);

    await win.getByTestId('window-close').click();
    await expect(win).toBeHidden();
  });
});
