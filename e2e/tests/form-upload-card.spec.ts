import { expect, test, type APIRequestContext } from '@playwright/test';
import { adminSession, apiGet, apiPost, cleanupTestData, loginAsAdmin, openRuntimeMenu } from '../helpers';

/** 上传卡片用例后清理测试数据（菜单、视图、表单） */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, views: true, forms: true });
});

interface UploadedFile {
  id: number;
  name: string;
  url: string;
}

/** 1x1 真实有效 PNG（红色像素） */
const PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** 夹具：经业务文件上传接口上传单个文件（source=business，与表单上传组件一致） */
async function uploadBusinessFile(
  request: APIRequestContext,
  token: string,
  name: string,
  mimeType: string,
  buffer: Buffer,
): Promise<UploadedFile> {
  const res = await request.post('/api/files/upload', {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      source: 'business',
      files: { name, mimeType, buffer },
    },
  });
  expect(res.ok(), `POST /api/files/upload ${name}`).toBeTruthy();
  return ((await res.json()).data as UploadedFile[])[0];
}

test.describe('上传字段 picture-card 卡片网格（#116，Seam B）', () => {
  test('图片缩略图预览/新窗口打开、非图片文件类型图标与截断名称、卡片增删、旧记录回显与只读态仅展示', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);

    // ---------- 夹具：业务文件 + 旧格式记录（{ id, name, url }[]）+ 表单菜单 ----------
    const image = await uploadBusinessFile(request, token, '样图.png', 'image/png', PNG_BUFFER);
    const longPdfName = '很长的合同附件名称用于验证超长截断与完整提示.pdf';
    const pdf = await uploadBusinessFile(request, token, longPdfName, 'application/pdf', Buffer.from('%PDF-1.4'));
    const txt = await uploadBusinessFile(
      request,
      token,
      '验收说明.txt',
      'text/plain',
      Buffer.from('hello upload card'),
    );

    const form = (await apiPost(request, token, '/api/forms', {
      name: '上传卡片设计单',
      tableName: 'e2e_t116_upload_card',
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题', props: {} },
        {
          type: 'upload',
          _fc_drag_tag: 'upload',
          field: 'files',
          title: '附件',
          // 旧表单可能残留 listType 配置：运行时固定卡片形态、不得读取该配置
          props: { action: '/api/files/upload', multiple: true, listType: 'text' },
        },
        {
          type: 'upload',
          _fc_drag_tag: 'upload',
          field: 'locked',
          title: '只读附件',
          props: { action: '/api/files/upload', multiple: true, disabled: true },
        },
      ],
    })) as { id: number };
    const record = (await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '上传卡片记录',
      files: [image, pdf, txt],
      locked: [image],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '上传卡片运行',
      icon: '🧪',
      sort: 17,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    await loginAsAdmin(page);
    const openedWin = await openRuntimeMenu(page, menu.id);
    await expect(openedWin.getByTestId('runtime-mode')).toHaveText('新增记录');

    // 旧记录直接以卡片回显（编辑态）
    await page.goto(`/desktop?recordId=${record.id}`);
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('编辑记录');

    const filesField = runtimeWin.getByTestId('runtime-field-files');
    await expect(filesField.locator('.runtime-upload-grid')).toBeVisible();
    await expect(filesField.locator('.runtime-upload-item')).toHaveCount(3);

    // 图片：缩略图 + 点击预览大图 + 新窗口打开链接
    const imageItem = filesField.getByTestId(`runtime-upload-item-files-${image.id}`);
    await expect(imageItem).toHaveAttribute('data-file-kind', 'image');
    const thumb = imageItem.getByTestId('runtime-upload-thumb');
    await expect(thumb).toHaveAttribute('src', image.url);
    await expect.poll(async () => thumb.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const openLink = imageItem.getByTestId(`runtime-upload-open-files-${image.id}`);
    await expect(openLink).toHaveAttribute('href', image.url);
    await expect(openLink).toHaveAttribute('target', '_blank');
    await expect(openLink).toHaveAttribute('rel', 'noopener');

    await imageItem.getByTestId(`runtime-upload-preview-files-${image.id}`).click();
    const viewer = page.locator('.el-image-viewer__wrapper');
    await expect(viewer).toBeVisible();
    await expect(viewer.locator('img.el-image-viewer__img')).toHaveAttribute('src', image.url);
    await viewer.locator('.el-image-viewer__close').click();
    await expect(viewer).toHaveCount(0);

    // 非图片：与文件管理一致的文件类型图标 + 文件名（超长截断带 title）
    const pdfItem = filesField.getByTestId(`runtime-upload-item-files-${pdf.id}`);
    await expect(pdfItem).toHaveAttribute('data-file-kind', 'pdf');
    await expect(pdfItem.getByTestId('file-type-icon')).toHaveAttribute('data-file-kind', 'pdf');
    const pdfName = pdfItem.locator('.runtime-upload-file-name');
    await expect(pdfName).toHaveText(longPdfName);
    await expect(pdfName).toHaveAttribute('title', longPdfName);
    expect(await pdfName.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(pdfItem.locator('.runtime-upload-file')).toHaveAttribute('href', pdf.url);
    await expect(pdfItem.locator('.runtime-upload-file')).toHaveAttribute('target', '_blank');

    const txtItem = filesField.getByTestId(`runtime-upload-item-files-${txt.id}`);
    await expect(txtItem).toHaveAttribute('data-file-kind', 'txt');
    await expect(txtItem.getByTestId('file-type-icon')).toHaveAttribute('data-file-kind', 'txt');
    await expect(txtItem).toContainText('验收说明.txt');

    // 可编辑态：每张卡片可移除，网格末尾有「+」上传卡片
    await expect(filesField.getByTestId('runtime-upload-trigger-files')).toBeVisible();
    const addButton = filesField.getByTestId('runtime-upload-button');
    await expect(addButton).toBeVisible();
    await expect(addButton).toContainText('+');
    await expect(filesField.getByTestId(`runtime-upload-remove-files-${image.id}`)).toBeVisible();
    await expect(filesField.getByTestId(`runtime-upload-remove-files-${pdf.id}`)).toBeVisible();

    // 新增：末尾「+」卡片触发上传，新卡片追加到网格
    await filesField.locator('input[type=file]').setInputFiles({
      name: '新图.png',
      mimeType: 'image/png',
      buffer: PNG_BUFFER,
    });
    await expect(filesField.locator('.runtime-upload-item')).toHaveCount(4);
    await expect(filesField.locator('.runtime-upload-item.is-image')).toHaveCount(2);

    // 移除：点击卡片右上角移除操作，卡片消失
    await filesField.getByTestId(`runtime-upload-remove-files-${pdf.id}`).click();
    await expect(pdfItem).toHaveCount(0);
    await expect(filesField.locator('.runtime-upload-item')).toHaveCount(3);

    // 保存：值仍为 { id, name, url }[] 格式，上传接口不变
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toBeVisible();
    const saved = (await apiGet(request, token, `/api/forms/${form.id}/records/${record.id}`)) as {
      files: UploadedFile[];
    };
    expect(saved.files).toHaveLength(3);
    expect(saved.files.map((item) => item.id)).toEqual(expect.arrayContaining([image.id, txt.id]));
    for (const item of saved.files) {
      expect(Object.keys(item).sort()).toEqual(['id', 'name', 'url']);
      expect(item.name).toBeTruthy();
      expect(item.url).toMatch(/^\/files\//);
    }
    expect(saved.files.some((item) => item.name === '新图.png')).toBe(true);

    // 禁用字段（等同于只读态）：仅展示卡片，不显示新增与移除
    const lockedField = runtimeWin.getByTestId('runtime-field-locked');
    await expect(lockedField.locator('.runtime-upload-item')).toHaveCount(1);
    await expect(
      lockedField.getByTestId(`runtime-upload-item-locked-${image.id}`).getByTestId('runtime-upload-thumb'),
    ).toHaveAttribute('src', image.url);
    await expect(lockedField.getByTestId('runtime-upload-trigger-locked')).toHaveCount(0);
    await expect(lockedField.getByTestId('runtime-upload-button')).toHaveCount(0);
    await expect(lockedField.locator('[data-testid^="runtime-upload-remove-locked-"]')).toHaveCount(0);
    await expect(lockedField.locator('input[type=file]')).toHaveCount(0);

    // ---------- 视图「查看」只读详情：仅展示卡片，无上传与移除 ----------
    const view = (await apiPost(request, token, '/api/views', {
      name: '上传卡片只读视图',
      formId: form.id,
      columns: [{ field: 'title', title: '标题', visible: true, order: 0, format: 'none' }],
      searchItems: [],
      pageSize: 20,
    })) as { id: number };
    const viewMenu = (await apiPost(request, token, '/api/menus', {
      name: '上传卡片只读',
      icon: '📋',
      sort: 18,
      contentType: 'view',
      target: String(view.id),
    })) as { id: number };

    await page.goto('/desktop');
    const viewIcon = page.locator(`.desktop-icon[data-menu-id="${viewMenu.id}"]`);
    await expect(viewIcon).toBeVisible();
    await viewIcon.dispatchEvent('dblclick');
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${viewMenu.id}"]`);
    await expect(viewWin.getByTestId('view-runtime-table')).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();
    const viewRow = viewWin.locator('.el-table__body tbody tr').filter({ hasText: '上传卡片记录' });
    await expect(viewRow).toHaveCount(1);
    await viewRow.getByTestId('view-row-view-btn').click();
    const readPane = viewWin.getByTestId('form-runtime-view');
    await expect(readPane.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(readPane.getByTestId('runtime-view-readonly-tip')).toBeVisible();

    const readField = readPane.getByTestId('runtime-field-files');
    await expect(readField.locator('[data-testid^="runtime-upload-item-files-"]')).toHaveCount(3);
    const readImageItem = readField.getByTestId(`runtime-upload-item-files-${image.id}`);
    await expect(readImageItem.getByTestId('runtime-upload-thumb')).toHaveAttribute('src', image.url);
    await expect(readImageItem.getByTestId(`runtime-upload-open-files-${image.id}`)).toHaveAttribute('href', image.url);
    const readTxtItem = readField.getByTestId(`runtime-upload-item-files-${txt.id}`);
    await expect(readTxtItem.getByTestId('file-type-icon')).toHaveAttribute('data-file-kind', 'txt');
    await expect(readField.getByTestId('runtime-upload-trigger-files')).toHaveCount(0);
    await expect(readField.getByTestId('runtime-upload-button')).toHaveCount(0);
    await expect(readField.locator('[data-testid^="runtime-upload-remove-files-"]')).toHaveCount(0);
    await expect(readField.locator('input[type=file]')).toHaveCount(0);
  });
});
