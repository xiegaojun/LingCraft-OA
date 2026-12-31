import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  adminToken,
  apiPut,
  clickPaletteItem,
  loginAsAdmin,
  openDesignerForNewForm,
  openWindowByIcon,
} from '../helpers';

interface ContrastSample {
  ratio: number;
  color: string;
  background: string;
}

/**
 * 读取元素文字颜色与其「有效背景」（沿祖先链合成半透明背景直到不透明），按 WCAG 相对亮度计算对比度。
 */
async function textContrast(locator: Locator): Promise<ContrastSample> {
  return locator.evaluate((el) => {
    const parse = (value: string): [number, number, number, number] => {
      const nums = (value.match(/[\d.]+/g) ?? []).map(Number);
      return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0, nums.length > 3 ? (nums[3] ?? 1) : 1];
    };
    const blend = (fg: number[], bg: number[]): number[] => {
      const a = fg[3] + bg[3] * (1 - fg[3]);
      if (a <= 0) return [0, 0, 0, 0];
      return [
        (fg[0] * fg[3] + bg[0] * bg[3] * (1 - fg[3])) / a,
        (fg[1] * fg[3] + bg[1] * bg[3] * (1 - fg[3])) / a,
        (fg[2] * fg[3] + bg[2] * bg[3] * (1 - fg[3])) / a,
        a,
      ];
    };
    let bg = [255, 255, 255, 1];
    const layers: number[][] = [];
    let cur: Element | null = el;
    while (cur && cur !== document.documentElement) {
      const layer = parse(getComputedStyle(cur).backgroundColor);
      if (layer[3] > 0) {
        layers.unshift(layer);
        if (layer[3] === 1) break;
      }
      cur = cur.parentElement;
    }
    for (const layer of layers) {
      bg = blend(layer, bg);
    }
    const fg = blend(parse(getComputedStyle(el).color), bg);
    const luminance = (c: number[]) => {
      const channels = c.slice(0, 3).map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };
    const l1 = luminance(fg);
    const l2 = luminance(bg);
    return {
      ratio: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05),
      color: getComputedStyle(el).color,
      background: `rgb(${bg
        .slice(0, 3)
        .map((v) => Math.round(v))
        .join(', ')})`,
    };
  });
}

/** 等待元素自身 CSS transition/animation 完成，避免在过渡中间色采样对比度 */
async function settleTransitions(locator: Locator): Promise<void> {
  await locator.evaluate((el) => Promise.all(el.getAnimations().map((anim) => anim.finished.catch(() => undefined))));
}

async function expectMinContrast(locator: Locator, minRatio: number, message: string): Promise<ContrastSample> {
  await expect
    .poll(async () => (await textContrast(locator)).ratio, { message, timeout: 3000, intervals: [100, 200, 300] })
    .toBeGreaterThanOrEqual(minRatio);
  return textContrast(locator);
}

async function switchTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  const htmlClass = theme === 'dark' ? 'dark' : 'light';
  if (await page.evaluate((cls) => document.documentElement.classList.contains(cls), htmlClass)) {
    return;
  }
  const settingsWin = await openWindowByIcon(page, 'settings');
  await settingsWin.getByTestId(`settings-theme-${theme}`).click();
  await expect
    .poll(() => page.evaluate((cls) => document.documentElement.classList.contains(cls), htmlClass))
    .toBe(true);
  await settingsWin.getByTestId('window-close').click();
  await expect(settingsWin).toHaveCount(0);
}

test.describe('主题状态对比度契约与 FormCreate 视觉收口（Seam B）', () => {
  test.afterEach(async ({ request }) => {
    const token = await adminToken(request);
    await apiPut(request, token, '/api/settings', {
      theme: 'dark',
      desktopPrefs: { sortBy: 'default', viewMode: 'large' },
      todoWidgetEnabled: true,
    });
  });

  test('普通按钮 hover、primary plain 常态/hover 与树失焦选中态在深浅两主题均 ≥4.5 且无纯琥珀选中底', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await loginAsAdmin(page);

    for (const theme of ['dark', 'light'] as const) {
      await switchTheme(page, theme);

      const fileWin = await openWindowByIcon(page, 'file-manage');
      await expect(fileWin.getByTestId('file-manage-panel')).toBeVisible();
      await fileWin.getByTestId('window-maximize').click();

      // 1. 普通默认按钮：真实 hover 后文字/背景对比度 ≥4.5
      const defaultBtn = fileWin.getByTestId('file-new-folder-btn');
      await expect(defaultBtn).toBeVisible();
      const defaultNormal = await textContrast(defaultBtn);
      expect(defaultNormal.ratio, `${theme} 默认按钮常态对比度`).toBeGreaterThanOrEqual(4.5);
      await defaultBtn.hover();
      await settleTransitions(defaultBtn);
      const defaultHover = await expectMinContrast(defaultBtn, 4.5, `${theme} 默认按钮 hover 对比度不足`);
      // 确认 hover 真的切换到了浅琥珀抬升底（不是未触发 hover 的假阳性）
      expect(defaultHover.background, `${theme} hover 背景应区别于常态`).not.toBe(defaultNormal.background);

      // 2. primary plain 按钮：常态与 hover 对比度均 ≥4.5
      const plainBtn = fileWin.getByTestId('file-global-search-btn');
      await expect(plainBtn).toBeVisible();
      await page.mouse.move(2, 2);
      const plainNormal = await textContrast(plainBtn);
      expect(plainNormal.ratio, `${theme} primary plain 常态对比度`).toBeGreaterThanOrEqual(4.5);
      await plainBtn.hover();
      await settleTransitions(plainBtn);
      const plainHover = await expectMinContrast(plainBtn, 4.5, `${theme} primary plain hover 对比度不足`);

      // 3. 树节点选中后失焦：is-current 背景与文字 ≥4.5 且非纯琥珀 #f5a524
      const treeNodes = fileWin.getByTestId('file-tree').locator('.el-tree-node__content');
      await expect(treeNodes.first()).toBeVisible();
      await treeNodes.nth(1).click();
      const currentNode = fileWin.getByTestId('file-tree').locator('.el-tree-node.is-current').first();
      await expect(currentNode).toBeVisible();
      // 点击窗口标题栏使树节点失焦
      await fileWin.getByTestId('window-titlebar').click({ position: { x: 80, y: 14 } });
      await expect
        .poll(() =>
          currentNode.evaluate((el) => {
            const content = el.querySelector(':scope > .el-tree-node__content');
            return content ? content.contains(document.activeElement) : false;
          }),
        )
        .toBe(false);

      const currentContent = currentNode.locator(':scope > .el-tree-node__content');
      await settleTransitions(currentContent);
      await expect
        .poll(() => currentContent.evaluate((el) => getComputedStyle(el).backgroundColor), {
          timeout: 3000,
          intervals: [100, 200, 300],
        })
        .not.toBe('rgb(245, 165, 36)');
      const currentBg = await currentContent.evaluate((el) => getComputedStyle(el).backgroundColor);
      // 无默认 slot 的树用 .el-tree-node__label，自定义 slot（如文件树）文本位于 .file-tree-node-name
      const label = currentContent.locator('.el-tree-node__label, .file-tree-node-name').first();
      await settleTransitions(label);
      const labelSample = await expectMinContrast(label, 4.5, `${theme} is-current label 对比度不足`);
      const tag = currentContent.locator('.file-tree-node-tag').first();
      if ((await tag.count()) > 0) {
        await expectMinContrast(tag, 4.5, `${theme} is-current tag 文字对比度不足`);
      }

      console.log(
        `[theme-contrast ${theme}] default hover=${defaultHover.ratio.toFixed(2)}, ` +
          `plain normal=${plainNormal.ratio.toFixed(2)} hover=${plainHover.ratio.toFixed(2)}, ` +
          `tree current bg=${currentBg} label=${labelSample.ratio.toFixed(2)}`,
      );

      await fileWin.getByTestId('window-close').click();
      await expect(fileWin).toHaveCount(0);
    }
  });

  test('表单设计器右侧 label 与左侧调色板可读、预览 plain 按钮对比度达标、powered-by 隐藏且预览弹窗适配主题', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await loginAsAdmin(page);

    for (const theme of ['dark', 'light'] as const) {
      await switchTheme(page, theme);
      const designer = await openDesignerForNewForm(page, `主题设计器${theme}`, `lc_theme_ui_${theme}`);
      await clickPaletteItem(designer, '单行文本');

      // 右侧配置 label 颜色与背景对比度 ≥4.5
      const rightLabel = designer.locator('._fc-r .el-form-item__label:visible').first();
      await expect(rightLabel).toBeVisible();
      const labelSample = await textContrast(rightLabel);
      expect(labelSample.ratio, `${theme} ._fc-r label 对比度 (${JSON.stringify(labelSample)})`).toBeGreaterThanOrEqual(
        4.5,
      );

      // 组件样式配置（设计器「样式」区 ConfigItem：尺寸/颜色/背景/边框/圆角/字体…）label 与其它 label 同色且对比度达标
      const styleLabels = designer.locator('._fd-style-config ._fd-ci-label:visible');
      await expect(styleLabels.first()).toBeVisible();
      const styleLabelCount = await styleLabels.count();
      expect(styleLabelCount, `${theme} 样式配置 label 应存在`).toBeGreaterThan(0);
      for (let index = 0; index < styleLabelCount; index += 1) {
        const styleLabel = styleLabels.nth(index);
        const text = (await styleLabel.innerText()).trim();
        const sample = await textContrast(styleLabel);
        expect(
          sample.ratio,
          `${theme} 样式配置 label「${text}」对比度 (${JSON.stringify(sample)})`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(sample.color, `${theme} 样式配置 label「${text}」颜色应与右侧其它 label 一致`).toBe(labelSample.color);
      }

      // 左侧调色板名称与图标在主题表面可读
      const paletteItem = designer.locator('._fc-l-item:visible').first();
      const paletteNameSample = await textContrast(paletteItem.locator('._fc-l-name'));
      expect(paletteNameSample.ratio, `${theme} 调色板名称对比度`).toBeGreaterThanOrEqual(4.5);
      const paletteIconSample = await textContrast(paletteItem.locator('._fc-l-icon .fc-icon'));
      expect(paletteIconSample.ratio, `${theme} 调色板图标对比度`).toBeGreaterThanOrEqual(3);

      // 原生「预览」type="primary" plain 按钮常态与 hover 均 ≥4.5
      const previewBtn = designer.locator('._fc-m-tools').getByRole('button', { name: '预览' }).first();
      await expect(previewBtn).toBeVisible();
      await expect(previewBtn).toHaveClass(/is-plain/);
      await page.mouse.move(2, 2);
      const previewNormal = await textContrast(previewBtn);
      expect(previewNormal.ratio, `${theme} 预览按钮常态对比度`).toBeGreaterThanOrEqual(4.5);
      await previewBtn.hover();
      await settleTransitions(previewBtn);
      const previewHover = await expectMinContrast(previewBtn, 4.5, `${theme} 预览按钮 hover 对比度不足`);

      // powered-by 链接不可见且无可见渲染盒，且画布容器为 logo 预留的 36px 底部 padding 已回收至 20px
      const poweredBy = designer.locator('._fc-m-con a[href="https://form-create.com/"]');
      await expect(poweredBy).toHaveCount(1);
      await expect(poweredBy).toBeHidden();
      const poweredBox = await poweredBy.boundingBox();
      expect(
        poweredBox === null || (poweredBox.width === 0 && poweredBox.height === 0),
        `${theme} powered-by 不应有可见尺寸`,
      ).toBe(true);
      const conPaddingBottom = await designer
        .locator('._fc-m-con')
        .first()
        .evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingBottom));
      expect(conPaddingBottom, `${theme} 画布容器底部 padding 应回收`).toBeLessThanOrEqual(21);

      // 预览弹窗背景/文字随主题且 label 可读
      await page.mouse.move(2, 2);
      await previewBtn.click();
      const previewDialog = page.locator('._fd-preview-dialog');
      await expect(previewDialog).toBeVisible();
      const dialogBgBrightness = await previewDialog.evaluate((el) => {
        const c = getComputedStyle(el)
          .backgroundColor.match(/[\d.]+/g)
          ?.map(Number) ?? [0, 0, 0];
        return (c[0] + c[1] + c[2]) / 3;
      });
      if (theme === 'dark') {
        expect(dialogBgBrightness, `${theme} 预览弹窗背景应为深色表面`).toBeLessThan(80);
      } else {
        expect(dialogBgBrightness, `${theme} 预览弹窗背景应为浅色表面`).toBeGreaterThan(180);
      }
      const dialogTab = previewDialog.locator('.el-tabs__item.is-active').first();
      const tabSample = await textContrast(dialogTab);
      expect(tabSample.ratio, `${theme} 预览弹窗页签对比度`).toBeGreaterThanOrEqual(4.5);
      await page.keyboard.press('Escape');
      await expect(previewDialog).toBeHidden();

      // 库原生「设置事件」弹窗：头部抬升底、CodeMirror 正文与行号可读（双主题）
      await designer.locator('._fd-event').getByRole('button', { name: '设置事件' }).first().click();
      const eventDialog = page.locator('._fd-event-dialog');
      await expect(eventDialog).toBeVisible();
      const eventHead = eventDialog.locator('._fd-event-head').first();
      const headBg = await eventHead.evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(headBg, `${theme} 事件弹窗头部不得为亮白 #f8f9ff`).not.toBe('rgb(248, 249, 255)');
      // 创建一个事件以渲染内嵌 CodeMirror
      await eventDialog.locator('button', { hasText: '创建事件' }).first().click();
      await page.locator('._fd-event-dropdown:visible .el-dropdown-menu__item:not(.is-disabled)').first().click();
      const cm = eventDialog.locator('.CodeMirror').first();
      await expect(cm).toBeVisible();
      const cmSample = await textContrast(cm);
      expect(cmSample.ratio, `${theme} CodeMirror 正文对比度 (${JSON.stringify(cmSample)})`).toBeGreaterThanOrEqual(
        4.5,
      );
      const linenumSample = await textContrast(eventDialog.locator('.CodeMirror-linenumber').first());
      expect(linenumSample.ratio, `${theme} CodeMirror 行号对比度`).toBeGreaterThanOrEqual(4.5);
      const methodSpan = eventDialog.locator('._fd-event-method > span:first-child > span').first();
      const methodSample = await textContrast(methodSpan);
      expect(methodSample.ratio, `${theme} 事件方法名对比度`).toBeGreaterThanOrEqual(4.5);
      console.log(
        `[theme-contrast event ${theme}] CodeMirror=${cmSample.ratio.toFixed(2)}, ` +
          `linenum=${linenumSample.ratio.toFixed(2)}, method=${methodSample.ratio.toFixed(2)}`,
      );
      await eventDialog.locator('.el-dialog__footer').getByRole('button', { name: '取消' }).click();
      await expect(eventDialog).toBeHidden();

      console.log(
        `[theme-contrast form ${theme}] right label=${labelSample.ratio.toFixed(2)}, ` +
          `preview plain normal=${previewNormal.ratio.toFixed(2)} hover=${previewHover.ratio.toFixed(2)}, ` +
          `poweredBy hidden=true`,
      );

      // 关闭设计器窗口，切主题后重开干净实例
      const formWin = page.locator('[data-testid="window"][data-menu-code="form-design"]');
      await formWin.getByTestId('window-close').click();
      await expect(formWin).toHaveCount(0);
    }
  });
});
