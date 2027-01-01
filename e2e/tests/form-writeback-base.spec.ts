import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  cleanupTestData,
  clickPaletteExact,
  loginAsAdmin,
  openDesignerForNewForm,
  rightItem,
} from '../helpers';

/**
 * 票 #139：写回基座 —— 属性面板即时写回与 JSON 模块降级（ADR-0029）。
 * - 关闭上游 updateConfigOnBlur，属性面板新增键即时写入 activeRule，无需失焦即可保存；
 * - 左侧 JSON 模块转为只读导出，禁用编辑并提示导入不可用。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true, roles: true });
});

test.describe('属性面板即时写回与 JSON 只读导出（#139）', () => {
  test('属性面板新增键填写后直接保存即生效（无需失焦）', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '写回基座音频', 'e2e_t139_audio');
    await clickPaletteExact(designer, '单行文本');
    await clickPaletteExact(designer, '音频');

    const src = 'http://127.0.0.1:7101/api/files/demo.mp3';
    await rightItem(designer, '音频地址').locator('input').fill(src);

    // 阻止保存按钮 mousedown 抢焦点，模拟「填完直接保存、不触发属性输入失焦」
    const saveButton = designer.locator('._fc-m-tools').getByRole('button', { name: '保存', exact: false }).first();
    await saveButton.evaluate((el) => el.addEventListener('mousedown', (e) => e.preventDefault(), { capture: true }));

    const saveResponsePromise = page.waitForResponse(
      (res) => res.request().method() === 'POST' && res.url().endsWith('/api/forms'),
      { timeout: 20_000 },
    );
    await saveButton.click();
    const saveResponse = await saveResponsePromise;
    const payload = saveResponse.request().postDataJSON() as {
      rule: Array<{ type?: string; props?: Record<string, unknown> }>;
    };
    expect(payload.rule.find((node) => node.type === 'lcAudio')?.props?.src, '保存请求应包含新填音频地址').toBe(src);
    expect(saveResponse.ok(), '表单创建应成功').toBeTruthy();
    const created = (await saveResponse.json()).data as { id: number };

    const saved = (await apiGet(request, token, `/api/forms/${created.id}`)) as {
      rule: Array<{ type?: string; props?: Record<string, unknown> }>;
    };
    expect(saved.rule.find((node) => node.type === 'lcAudio')?.props?.src, '保存接口返回应包含新填音频地址').toBe(src);
  });
});
