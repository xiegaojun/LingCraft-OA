import { expect, test, type Locator } from '@playwright/test';
import { cleanupTestData, clickPaletteExact, loginAsAdmin, openDesignerForNewForm } from '../helpers';

/**
 * 票 #115：设计器组件面板与拖拽规则中「文字」「展示值」「链接」「段落」「中文大写金额」5 个组件
 * 原先引用的 icon-text 不在设计器内置图标字体（icon.css）中导致图标空白；
 * 改为内置语义图标类后，面板图标与拖拽规则图标（画布大纲树节点 _menu.icon）均存在且非空、互一致。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

const EXPECTED_ICONS: Array<{ label: string; icon: string }> = [
  { label: '文字', icon: 'icon-write' },
  { label: '展示值', icon: 'icon-value' },
  { label: '链接', icon: 'icon-link' },
  { label: '段落', icon: 'icon-paragraph' },
  { label: '中文大写金额', icon: 'icon-bill' },
];

async function expectBuiltinIcon(icon: Locator, expectedClass: string, subject: string): Promise<void> {
  await expect(icon, `${subject}应渲染图标元素`).toHaveCount(1);
  await expect(icon, `${subject}应带内置图标字体基类`).toHaveClass(/\bfc-icon\b/);
  await expect(icon, `${subject}应使用语义图标类 ${expectedClass}`).toHaveClass(new RegExp(`\\b${expectedClass}\\b`));
  const before = await icon.evaluate((el) => {
    const style = window.getComputedStyle(el, '::before');
    return { content: style.content, fontFamily: style.fontFamily };
  });
  expect(before.fontFamily, `${subject}应使用 fc-icon 图标字体`).toContain('fc-icon');
  expect(before.content, `${subject}的 ::before 字形不应为空（${expectedClass} 需在 icon.css 中存在）`).not.toBe(
    'none',
  );
  expect(before.content.replace(/['"]/g, '').trim().length, `${subject}的 ::before 字形内容不应为空`).toBeGreaterThan(
    0,
  );
}

test.describe('表单设计器组件图标（#115）', () => {
  test('文字/展示值/链接/段落/中文大写金额：组件面板图标存在且非空，拖拽规则图标与面板一致', async ({ page }) => {
    test.setTimeout(180_000);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '组件图标验证', 'e2e_t115_icons');

    // 1. 组件面板：5 个组件均有非空内置图标
    for (const { label, icon } of EXPECTED_ICONS) {
      const paletteItem = designer
        .locator('._fc-l-item')
        .filter({ hasText: new RegExp(`^${label}$`) })
        .first();
      await expect(paletteItem, `组件面板应提供「${label}」`).toBeVisible();
      await expectBuiltinIcon(paletteItem.locator('._fc-l-icon .fc-icon'), icon, `组件面板「${label}」`);
    }

    // 2. 拖拽规则：依次加入画布后，大纲树节点图标（来自拖拽规则 _menu.icon）与组件面板一致
    for (const { label } of EXPECTED_ICONS) {
      await clickPaletteExact(designer, label);
    }
    await designer.locator('._fc-l-tab').filter({ hasText: '大纲' }).click();
    for (const { label, icon } of EXPECTED_ICONS) {
      const node = designer.locator('._fc-tree-node').filter({ hasText: label }).first();
      await expect(node, `大纲应包含「${label}」`).toBeVisible();
      await expectBuiltinIcon(node.locator('._fc-tree-label .fc-icon'), icon, `拖拽规则「${label}」`);
    }
  });
});
