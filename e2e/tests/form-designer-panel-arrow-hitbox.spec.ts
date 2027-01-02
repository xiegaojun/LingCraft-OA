import { expect, test, type Locator, type Page } from '@playwright/test';
import { cleanupTestData, loginAsAdmin, openDesignerForNewForm } from '../helpers';

/**
 * 票 #150：设计器左右面板收起/展开箭头命中区放大。
 * 上游 `@form-create/designer` 的 `._fc-l-close/_fc-r-close/_fc-l-open/_fc-r-open`
 * 原始命中区仅约 12px 宽，难以点击；项目经 `web/src/styles/console.css` 的
 * `:root` 覆盖把命中区放大到不小于 24px 见方，配色沿用既有 `--lc-*` 主题令牌。
 * 本用例断言：命中区尺寸（元素盒 ≥ 24×24）、展开/收起行为不受影响、
 * 背景与描边取值与主题令牌 `--lc-surface-raised` / `--lc-border` 一致。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

async function readTokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement('div');
    probe.style.display = 'none';
    probe.style.backgroundColor = `var(${name})`;
    document.documentElement.appendChild(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  }, token);
}

async function expectArrowHitbox(arrow: Locator, label: string): Promise<void> {
  const box = await arrow.boundingBox();
  expect(box, `${label}应可测量到命中区`).not.toBeNull();
  expect(box!.width, `${label}命中区宽度应不小于 24px`).toBeGreaterThanOrEqual(24);
  expect(box!.height, `${label}命中区高度应不小于 24px`).toBeGreaterThanOrEqual(24);
}

async function expectArrowTokenColors(page: Page, arrow: Locator, label: string): Promise<void> {
  const surface = await readTokenColor(page, '--lc-surface-raised');
  const border = await readTokenColor(page, '--lc-border');
  const colors = await arrow.evaluate((el) => {
    const style = getComputedStyle(el);
    return { background: style.backgroundColor, borderColor: style.borderTopColor };
  });
  expect(colors.background, `${label}背景应使用 --lc-surface-raised 令牌`).toBe(surface);
  expect(colors.borderColor, `${label}描边应使用 --lc-border 令牌`).toBe(border);
}

test.describe('表单设计器面板箭头命中区（#150）', () => {
  test('左右面板收起/展开箭头命中区不小于 24px，配色走主题令牌，展开收起行为不变', async ({ page }) => {
    test.setTimeout(180_000);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '箭头命中区验证', 'e2e_t150_arrow');

    // 1. 面板展开态：左右收起箭头命中区 ≥ 24×24 且配色来自主题令牌
    const lClose = designer.locator('._fc-l-close');
    await expect(lClose, '左面板收起箭头应可见').toBeVisible();
    await expectArrowHitbox(lClose, '左面板收起箭头');
    await expectArrowTokenColors(page, lClose, '左面板收起箭头');

    const rClose = designer.locator('._fc-r-close');
    await expect(rClose, '右面板收起箭头应可见').toBeVisible();
    await expectArrowHitbox(rClose, '右面板收起箭头');
    await expectArrowTokenColors(page, rClose, '右面板收起箭头');

    // 2. 收起行为不受影响：点击左收起箭头后面板关闭、展开箭头出现且命中区达标
    await lClose.click();
    const lOpen = designer.locator('._fc-l-open');
    await expect(lOpen, '左面板展开箭头应在收起后出现').toBeVisible();
    await expect(designer.locator('._fc-l')).toHaveCount(0);
    await expectArrowHitbox(lOpen, '左面板展开箭头');
    await expectArrowTokenColors(page, lOpen, '左面板展开箭头');

    // 3. 右面板同样收起/展开往返一次，确认行为链路
    await rClose.click();
    const rOpen = designer.locator('._fc-r-open');
    await expect(rOpen, '右面板展开箭头应在收起后出现').toBeVisible();
    await expectArrowHitbox(rOpen, '右面板展开箭头');
    await expectArrowTokenColors(page, rOpen, '右面板展开箭头');
    await rOpen.click();
    await expect(designer.locator('._fc-r-close')).toBeVisible();

    // 4. 左面板展开恢复
    await lOpen.click();
    await expect(designer.locator('._fc-l-close')).toBeVisible();
  });
});
