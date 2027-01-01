import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteExact,
  fillRight,
  loginAsAdmin,
  openDesignerForNewForm,
  openRuntimeMenu,
  rightItem,
  toastOf,
  windowFor,
} from '../helpers';

/** 票 #146：媒体与关联表单的默认规则合法（ADR-0030） */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

interface SavedForm {
  id: number;
  name: string;
  rule: Array<{ type?: string; _fc_drag_tag?: string; props?: Record<string, unknown> }>;
  layout: Array<{ type?: string; src?: string }>;
  fields: Array<{ name: string; type: string; targetFormId?: number }>;
}

test.describe('默认规则合法：媒体与关联表单（#146）', () => {
  test('三类媒体拖入后直接保存成功，运行时显示「未配置地址」占位', async ({ page, request }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '媒体默认规则单', 'e2e_t146_media_default');
    const designWin = windowFor(page, 'form-design');

    await clickPaletteExact(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '标题');
    await clickPaletteExact(designer, '音频');
    await clickPaletteExact(designer, '视频');
    await clickPaletteExact(designer, '内嵌页面');

    // 未填地址直接保存应成功（默认态合法）
    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const forms = await apiGetList<SavedForm>(request, token, '/api/forms');
    const listed = forms.find((form) => form.name === '媒体默认规则单')!;
    expect(listed).toBeTruthy();
    const saved = (await apiGet(request, token, `/api/forms/${listed.id}`)) as SavedForm;
    for (const type of ['audio', 'video', 'iframe']) {
      expect(saved.layout.find((node) => node.type === type)?.src, `${type} 默认地址为空`).toBe('');
    }

    const menu = (await apiPost(request, token, '/api/menus', {
      name: '媒体默认运行',
      icon: '🎵',
      sort: 253,
      contentType: 'form',
      target: String(saved.id),
    })) as { id: number };
    const runtimeWin = await openRuntimeMenu(page, menu.id);
    for (const testid of ['runtime-audio', 'runtime-video', 'runtime-iframe-box']) {
      await expect(runtimeWin.getByTestId(testid)).toContainText('未配置地址');
    }
    expect(await runtimeWin.getByTestId('runtime-audio').locator('audio').count()).toBe(0);
    expect(await runtimeWin.getByTestId('runtime-video').locator('video').count()).toBe(0);
    expect(await runtimeWin.getByTestId('runtime-iframe-box').locator('iframe').count()).toBe(0);
  });

  test('填写合法地址后写入规则并在运行时生效，非 http(s) 地址仍被服务端拒绝', async ({ page, request }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '媒体合法地址单', 'e2e_t146_media_valid');
    const designWin = windowFor(page, 'form-design');

    await clickPaletteExact(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await clickPaletteExact(designer, '音频');
    await designer.getByTestId('designer-preview-lcAudio').click();
    await fillRight(designer, '音频地址', '/files/demo.mp3');
    await clickPaletteExact(designer, '视频');
    await designer.getByTestId('designer-preview-lcVideo').click();
    await fillRight(designer, '视频地址', 'https://example.com/demo.mp4');
    await clickPaletteExact(designer, '内嵌页面');
    await designer.getByTestId('designer-preview-lcIframe').click();
    await fillRight(designer, '内嵌页面地址', 'https://example.com/embed');

    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const forms = await apiGetList<SavedForm>(request, token, '/api/forms');
    const listed = forms.find((form) => form.name === '媒体合法地址单')!;
    const saved = (await apiGet(request, token, `/api/forms/${listed.id}`)) as SavedForm;
    expect(saved.layout.find((node) => node.type === 'audio')?.src).toBe('/files/demo.mp3');
    expect(saved.layout.find((node) => node.type === 'video')?.src).toBe('https://example.com/demo.mp4');
    expect(saved.layout.find((node) => node.type === 'iframe')?.src).toBe('https://example.com/embed');

    await designWin.getByTestId('window-close').click();
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '媒体合法运行',
      icon: '🎬',
      sort: 254,
      contentType: 'form',
      target: String(saved.id),
    })) as { id: number };
    const runtimeWin = await openRuntimeMenu(page, menu.id);
    await expect(runtimeWin.getByTestId('runtime-audio-player')).toHaveAttribute('src', '/files/demo.mp3');
    await expect(runtimeWin.getByTestId('runtime-video-player')).toHaveAttribute('src', 'https://example.com/demo.mp4');
    await expect(runtimeWin.getByTestId('runtime-iframe')).toHaveAttribute('src', 'https://example.com/embed');

    // 改选非法地址（非 http(s)）仍被拒绝并给出原有提示，且服务端拒绝非法规则写入
    await runtimeWin.getByTestId('window-close').click();
    await page.goto('/desktop');
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin2 = windowFor(page, 'form-design');
    await designWin2.getByTestId('window-maximize').click();
    const row = designWin2
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '媒体合法地址单' });
    await row.getByTestId('form-edit-btn').click();
    const designer2 = designWin2.getByTestId('form-designer');
    await expect(designer2).toBeVisible();
    await designer2.getByTestId('designer-preview-lcAudio').click();
    await fillRight(designer2, '音频地址', 'javascript:alert(1)');
    await clickDesignerToolbar(designer2, '保存');
    await expect(designer2.locator('.el-alert--error')).toContainText('音频地址不合法');
    expect(toastOf(page, '表单已保存')).toBeHidden();
    const badRule = saved.rule.map((node) =>
      node._fc_drag_tag === 'lcAudio' ? { ...node, props: { ...node.props, src: 'javascript:alert(1)' } } : node,
    );
    const badRes = await request.put(`/api/forms/${saved.id}`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { name: saved.name, rule: badRule },
    });
    expect(badRes.status(), JSON.stringify(await badRes.json())).toBe(400);
    const detail = (await apiGet(request, token, `/api/forms/${saved.id}`)) as SavedForm;
    expect(detail.layout.find((node) => node.type === 'audio')?.src).toBe('/files/demo.mp3');
  });

  test('关联表单拖入自动选中首个可用目标表单并直接保存成功，改选不存在目标仍被拒绝', async ({ page, request }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const fixture = (await apiPost(request, token, '/api/forms', {
      name: '关联目标夹具',
      fields: [{ name: 'title', label: '标题', type: 'input' }],
    })) as { id: number; name: string };
    const options = (await apiGet(request, token, '/api/forms/options')) as {
      forms: Array<{ id: number; name: string }>;
    };
    expect(options.forms.length).toBeGreaterThan(0);
    const firstTarget = options.forms[0];
    expect(firstTarget.id).toBe(fixture.id);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '关联默认规则单', 'e2e_t146_relation');
    const designWin = windowFor(page, 'form-design');

    await clickPaletteExact(designer, '关联表单');
    await expect(rightItem(designer, '目标表单')).toContainText(firstTarget.name);

    // 未手动选择目标直接保存应成功，并写入首个可用目标表单
    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const forms = await apiGetList<SavedForm>(request, token, '/api/forms');
    const listed = forms.find((form) => form.name === '关联默认规则单')!;
    const saved = (await apiGet(request, token, `/api/forms/${listed.id}`)) as SavedForm;
    expect(saved.fields.find((field) => field.type === 'relation')?.targetFormId).toBe(firstTarget.id);

    // 改选不存在目标表单：服务端仍拒绝并给出原有提示
    const staleRule = saved.rule.map((node) =>
      node._fc_drag_tag === 'lcRelation' ? { ...node, props: { ...node.props, targetFormId: 999999 } } : node,
    );
    const badRes = await request.put(`/api/forms/${saved.id}`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { name: saved.name, rule: staleRule },
    });
    const badBody = (await badRes.json()) as { message: string };
    expect(badRes.status(), JSON.stringify(badBody)).toBe(400);
    expect(badBody.message).toContain('目标表单不存在');
  });
});
