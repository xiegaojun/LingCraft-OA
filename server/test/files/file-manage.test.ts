import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, resetRbacFixtures } from '../helpers/database.ts';

interface FileItemBody {
  id: number;
  name: string;
  key: string;
  url: string;
  size: number;
  mime: string;
  folderId: number;
  folderName: string;
  folderPath: string[];
  source: string;
  uploaderId: number | null;
  uploaderName: string | null;
  createdAt: string | null;
}

interface FolderItemBody {
  id: number;
  name: string;
  parentId: number | null;
  kind: string;
  sort: number;
  readonly: boolean;
}

interface FolderTreeNodeBody extends FolderItemBody {
  children: FolderTreeNodeBody[];
}

interface FileListBody {
  list: FileItemBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface UploadSpec {
  filename: string;
  content: string | Buffer;
  contentType?: string;
  field?: string;
}

describe('文件管理：权限、文件夹树/CRUD/只读归档、文件列表/重命名/移动/下载/软删（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let fileManageMenuId: number;
  let profileMenuId: number;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetRbacFixtures();
    // 清理上一个用例产生的文件与用户/归档子文件夹（保留两个只读归档根，保证用例相互隔离）
    await executeSql('DELETE FROM sys_file');
    await executeSql('DELETE FROM sys_file_folder WHERE parent_id IS NOT NULL');
    await executeSql('DELETE FROM sys_file_folder WHERE kind = ?', ['user']);
    const menusRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect(menusRes.status).toBe(200);
    const menus = (menusRes.body.data as { list: Array<{ id: number; code: string | null }> }).list;
    fileManageMenuId = menus.find((menu) => menu.code === 'file-manage')!.id;
    profileMenuId = menus.find((menu) => menu.code === 'profile')!.id;
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createRoleWithMenus(name: string, menuIds: number[]): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send({ name, menuIds });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  /** 内置应用固定按钮配置 id（角色权限树） */
  async function fixedButtonConfigIds(menuCode: string): Promise<number[]> {
    const res = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(res.status).toBe(200);
    const tree = (res.body.data as { tree: Array<{ code: string | null; children: Array<{ configId: number }> }> })
      .tree;
    return (tree.find((node) => node.code === menuCode)?.children ?? []).map((child) => child.configId);
  }

  async function createUser(username: string, roleIds: number[]): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      username,
      name: '鲍勃',
      password: 'bob-pass-1',
      roleIds,
    });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function createFileManager(): Promise<{ token: string; userId: number }> {
    const roleRes = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: '文件管理员',
      menuIds: [fileManageMenuId],
      buttonConfigIds: await fixedButtonConfigIds('file-manage'),
    });
    expect(roleRes.status).toBe(200);
    const userId = await createUser('fileadmin', [roleRes.body.data.id as number]);
    const login = await loginAs(app, 'fileadmin', 'bob-pass-1');
    return { token: login.token, userId };
  }

  async function uploadFiles(token: string, fields: Record<string, string>, specs: UploadSpec[]) {
    let req = app.httpRequest().post('/api/files/upload').set('Authorization', `Bearer ${token}`);
    for (const [key, value] of Object.entries(fields)) {
      req = req.field(key, value);
    }
    for (const spec of specs) {
      const content = Buffer.isBuffer(spec.content) ? spec.content : Buffer.from(spec.content);
      req = req.attach(spec.field ?? 'files', content, {
        filename: spec.filename,
        contentType: spec.contentType ?? 'application/octet-stream',
      });
    }
    return req;
  }

  async function uploadOne(
    token: string,
    fields: Record<string, string>,
    filename: string,
    content = 'hello',
    contentType = 'text/plain',
  ): Promise<FileItemBody> {
    const res = await uploadFiles(token, fields, [{ filename, content, contentType }]);
    expect(res.status).toBe(200);
    return (res.body.data as FileItemBody[])[0];
  }

  async function fetchTree(token = adminToken): Promise<FolderTreeNodeBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/files/folders/tree'), token);
    expect(res.status).toBe(200);
    return res.body.data as FolderTreeNodeBody[];
  }

  function findNode(
    nodes: FolderTreeNodeBody[],
    predicate: (node: FolderTreeNodeBody) => boolean,
  ): FolderTreeNodeBody | null {
    for (const node of nodes) {
      if (predicate(node)) return node;
      const found = findNode(node.children, predicate);
      if (found) return found;
    }
    return null;
  }

  async function createFolder(name: string, parentId?: number | null, token = adminToken) {
    const payload: Record<string, unknown> = { name };
    if (parentId !== undefined) {
      payload.parentId = parentId;
    }
    return withAuth(app.httpRequest().post('/api/files/folders'), token).send(payload);
  }

  async function listFiles(
    query: Record<string, string | number | undefined>,
    token = adminToken,
  ): Promise<{ status: number; body: { code: number; message: string; data: FileListBody } }> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) {
        params.set(key, String(value));
      }
    }
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return withAuth(app.httpRequest().get(`/api/files${suffix}`), token);
  }

  test('无 file-manage 菜单权限的用户访问文件管理接口均 403；仍可上传 system/business 来源文件', async () => {
    const roleId = await createRoleWithMenus('普通员工', [profileMenuId]);
    await createUser('alice', [roleId]);
    const aliceToken = (await loginAs(app, 'alice', 'bob-pass-1')).token;

    const systemFile = await uploadOne(aliceToken, { source: 'system' }, 'alice-sys.txt');
    expect(systemFile.source).toBe('system');
    const businessFile = await uploadOne(aliceToken, { source: 'business' }, 'alice-biz.txt');
    expect(businessFile.source).toBe('business');

    const folderRes = await createFolder('alice-folder');
    expect(folderRes.status).toBe(200);
    const folderId = folderRes.body.data.id as number;

    const deniedRequests: Array<() => Promise<{ status: number; body: unknown }>> = [
      () => withAuth(app.httpRequest().get('/api/files/folders/tree'), aliceToken),
      () => withAuth(app.httpRequest().get('/api/files'), aliceToken),
      () => withAuth(app.httpRequest().post('/api/files/folders'), aliceToken).send({ name: '无权新建' }),
      () => withAuth(app.httpRequest().put(`/api/files/folders/${folderId}`), aliceToken).send({ name: '改名' }),
      () =>
        withAuth(app.httpRequest().post(`/api/files/folders/${folderId}/move`), aliceToken).send({ parentId: null }),
      () => withAuth(app.httpRequest().delete(`/api/files/folders/${folderId}`), aliceToken),
      () => withAuth(app.httpRequest().put(`/api/files/${systemFile.id}`), aliceToken).send({ name: '改名.txt' }),
      () => withAuth(app.httpRequest().post(`/api/files/${systemFile.id}/move`), aliceToken).send({ folderId }),
      () => withAuth(app.httpRequest().delete(`/api/files/${systemFile.id}`), aliceToken),
      () => withAuth(app.httpRequest().get(`/api/files/${systemFile.id}/download`), aliceToken),
      () =>
        uploadFiles(aliceToken, { source: 'file', folderId: String(folderId) }, [
          { filename: 'alice.txt', content: 'x', contentType: 'text/plain' },
        ]),
    ];
    for (const send of deniedRequests) {
      const res = await send();
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 403, data: null });
    }
  });

  test('拥有 file-manage 权限的用户可使用文件夹树/列表/新建文件夹；admin 超管亦可', async () => {
    const manager = await createFileManager();
    const tree = await fetchTree(manager.token);
    expect(Array.isArray(tree)).toBe(true);
    expect(tree.map((node) => node.name)).toEqual(expect.arrayContaining(['系统文件', '业务文件']));
    for (const root of tree.filter((node) => node.name === '系统文件' || node.name === '业务文件')) {
      expect(root.kind === 'system' || root.kind === 'business').toBe(true);
      expect(root.readonly).toBe(true);
    }

    const created = await createFolder('管理员的夹子', null, manager.token);
    expect(created.status).toBe(200);
    expect(created.body.data).toMatchObject({
      name: '管理员的夹子',
      parentId: null,
      kind: 'user',
      readonly: false,
    });

    const list = await listFiles({}, manager.token);
    expect(list.status).toBe(200);
    expect(list.body.data).toMatchObject({ list: [], total: 0, page: 1, pageSize: 10 });
  });

  test('文件夹树：系统/业务上传按日期归档到固定只读根下，归档节点全部只读', async () => {
    await uploadOne(adminToken, { source: 'system' }, 'sys.txt');
    await uploadOne(adminToken, { source: 'business' }, 'biz.txt');
    const tree = await fetchTree();

    const systemRoot = tree.find((node) => node.name === '系统文件');
    const businessRoot = tree.find((node) => node.name === '业务文件');
    expect(systemRoot).toBeTruthy();
    expect(businessRoot).toBeTruthy();
    expect(systemRoot).toMatchObject({ kind: 'system', readonly: true, parentId: null });
    expect(businessRoot).toMatchObject({ kind: 'business', readonly: true, parentId: null });

    const expectDatePath = (root: FolderTreeNodeBody) => {
      const now = new Date();
      const pad = (value: number) => String(value).padStart(2, '0');
      const year = root.children.find((node) => node.name === String(now.getFullYear()));
      expect(year, 'year folder').toBeTruthy();
      const month = year!.children.find((node) => node.name === pad(now.getMonth() + 1));
      expect(month, 'month folder').toBeTruthy();
      const day = month!.children.find((node) => node.name === pad(now.getDate()));
      expect(day, 'day folder').toBeTruthy();
      for (const node of [root, year!, month!, day!]) {
        expect(node.readonly).toBe(true);
        expect(node.kind).toBe(root.kind);
      }
      return day!;
    };
    const systemDay = expectDatePath(systemRoot!);
    const businessDay = expectDatePath(businessRoot!);
    expect(systemDay.id).not.toBe(businessDay.id);
  });

  test('归档文件夹只读：不可新建子文件夹/改名/移动/删除，file 来源不能上传到归档文件夹', async () => {
    await uploadOne(adminToken, { source: 'system' }, 'archived.txt');
    const tree = await fetchTree();
    const systemRoot = tree.find((node) => node.name === '系统文件')!;
    const dayFolder = findNode([systemRoot], (node) => node.parentId !== null && node.children.length === 0)!;
    expect(dayFolder).toBeTruthy();

    const createChild = await createFolder('非法子夹', systemRoot.id);
    expect(createChild.status).toBe(400);
    expect(createChild.body.message).toContain('只读');

    const renameRoot = await withAuth(app.httpRequest().put(`/api/files/folders/${systemRoot.id}`)).send({
      name: '改名',
    });
    expect(renameRoot.status).toBe(400);
    expect(renameRoot.body.message).toContain('只读');

    const moveRoot = await withAuth(app.httpRequest().post(`/api/files/folders/${systemRoot.id}/move`)).send({
      parentId: null,
    });
    expect(moveRoot.status).toBe(400);
    expect(moveRoot.body.message).toContain('只读');

    const deleteRoot = await withAuth(app.httpRequest().delete(`/api/files/folders/${systemRoot.id}`));
    expect(deleteRoot.status).toBe(400);
    expect(deleteRoot.body.message).toContain('只读');

    const deleteDay = await withAuth(app.httpRequest().delete(`/api/files/folders/${dayFolder.id}`));
    expect(deleteDay.status).toBe(400);
    expect(deleteDay.body.message).toContain('只读');

    const uploadToArchive = await uploadFiles(adminToken, { source: 'file', folderId: String(dayFolder.id) }, [
      { filename: 'x.txt', content: 'x', contentType: 'text/plain' },
    ]);
    expect(uploadToArchive.status).toBe(400);
    expect(uploadToArchive.body.message).toContain('只读');

    // 树未被修改
    const after = await fetchTree();
    expect(after.find((node) => node.name === '系统文件')?.id).toBe(systemRoot.id);
    expect(findNode(after, (node) => node.name === '非法子夹')).toBeNull();
  });

  test('用户文件夹：新建（含子文件夹）、重命名、移动、同级重名与非法移动/参数校验', async () => {
    const projectRes = await createFolder('项目资料');
    expect(projectRes.status).toBe(200);
    const project = projectRes.body.data as FolderItemBody;
    expect(project).toMatchObject({ name: '项目资料', parentId: null, kind: 'user', readonly: false });

    const childRes = await createFolder('合同', project.id);
    expect(childRes.status).toBe(200);
    const child = childRes.body.data as FolderItemBody;
    expect(child.parentId).toBe(project.id);

    const duplicateChild = await createFolder('合同', project.id);
    expect(duplicateChild.status).toBe(400);
    expect(duplicateChild.body.message).toContain('同名');
    const duplicateRoot = await createFolder('项目资料');
    expect(duplicateRoot.status).toBe(400);
    expect(duplicateRoot.body.message).toContain('同名');

    const renameRes = await withAuth(app.httpRequest().put(`/api/files/folders/${child.id}`)).send({
      name: '合同2026',
    });
    expect(renameRes.status).toBe(200);
    expect(renameRes.body.data).toMatchObject({ id: child.id, name: '合同2026' });
    const renamedChild = renameRes.body.data as FolderItemBody;

    const boxRes = await createFolder('归档箱');
    const box = boxRes.body.data as FolderItemBody;
    const moveChild = await withAuth(app.httpRequest().post(`/api/files/folders/${renamedChild.id}/move`)).send({
      parentId: box.id,
    });
    expect(moveChild.status).toBe(200);
    expect(moveChild.body.data).toMatchObject({ id: renamedChild.id, parentId: box.id, name: '合同2026' });

    // 不能移动到自身或其子孙文件夹
    const moveIntoSelf = await withAuth(app.httpRequest().post(`/api/files/folders/${box.id}/move`)).send({
      parentId: box.id,
    });
    expect(moveIntoSelf.status).toBe(400);
    const moveIntoDescendant = await withAuth(app.httpRequest().post(`/api/files/folders/${box.id}/move`)).send({
      parentId: renamedChild.id,
    });
    expect(moveIntoDescendant.status).toBe(400);

    // 不能移动到归档文件夹
    const systemRoot = (await fetchTree()).find((node) => node.name === '系统文件')!;
    const moveIntoArchive = await withAuth(app.httpRequest().post(`/api/files/folders/${box.id}/move`)).send({
      parentId: systemRoot.id,
    });
    expect(moveIntoArchive.status).toBe(400);
    expect(moveIntoArchive.body.message).toContain('只读');

    // 非法参数
    for (const [method, url, payload] of [
      ['post', '/api/files/folders', { name: '   ' }],
      ['post', '/api/files/folders', { name: 'x'.repeat(65) }],
      ['post', `/api/files/folders/${box.id}/move`, { parentId: 'abc' }],
      ['put', `/api/files/folders/${box.id}`, { name: '' }],
    ] as const) {
      const req = app.httpRequest()[method](url).set('Authorization', `Bearer ${adminToken}`);
      const res = await req.send(payload);
      expect(res.status, `${method} ${url}`).toBe(400);
    }
    const missingParent = await createFolder('孤儿', 999999);
    expect(missingParent.status).toBe(404);
    const missingMoveTarget = await withAuth(app.httpRequest().post(`/api/files/folders/${box.id}/move`)).send({
      parentId: 999999,
    });
    expect(missingMoveTarget.status).toBe(404);
    const renameMissing = await withAuth(app.httpRequest().put('/api/files/folders/999999')).send({ name: 'x' });
    expect(renameMissing.status).toBe(404);

    // 树中层次正确：合同2026 已移入根级的归档箱；原父文件夹项目资料为空
    const tree = await fetchTree();
    const projectNode = tree.find((node) => node.id === project.id)!;
    expect(projectNode.children).toEqual([]);
    const boxNode = tree.find((node) => node.id === box.id)!;
    expect(boxNode.children.map((node) => node.name)).toEqual(['合同2026']);
  });

  test('文件管理内上传（file 来源多选）落在用户文件夹，列表支持按文件夹、关键词与统一分页形状', async () => {
    const folderRes = await createFolder('我的文档');
    const folder = folderRes.body.data as FolderItemBody;

    const uploadRes = await uploadFiles(adminToken, { source: 'file', folderId: String(folder.id) }, [
      { filename: '季度报告.txt', content: 'report', contentType: 'text/plain' },
      { filename: '预算表.xlsx', content: 'xlsx-bytes', contentType: 'application/vnd.ms-excel' },
    ]);
    expect(uploadRes.status).toBe(200);
    const uploaded = uploadRes.body.data as FileItemBody[];
    expect(uploaded).toHaveLength(2);
    for (const file of uploaded) {
      expect(file).toMatchObject({
        source: 'file',
        folderId: folder.id,
        folderName: '我的文档',
        folderPath: ['我的文档'],
        uploaderName: '超级管理员',
      });
      expect(file.url).toBe(`/files/${file.key}`);
    }

    // 缺省 folderId / 归档文件夹 / 不存在文件夹
    const noFolder = await uploadFiles(adminToken, { source: 'file' }, [
      { filename: 'a.txt', content: 'a', contentType: 'text/plain' },
    ]);
    expect(noFolder.status).toBe(400);
    const missingFolder = await uploadFiles(adminToken, { source: 'file', folderId: '999999' }, [
      { filename: 'a.txt', content: 'a', contentType: 'text/plain' },
    ]);
    expect(missingFolder.status).toBe(404);

    const byFolder = await listFiles({ folderId: folder.id });
    expect(byFolder.status).toBe(200);
    expect(byFolder.body.data).toMatchObject({ total: 2, page: 1, pageSize: 10 });
    expect(byFolder.body.data.list.map((file) => file.name).sort()).toEqual(['季度报告.txt', '预算表.xlsx'].sort());
    expect(byFolder.body.data.list[0]).toMatchObject({
      folderId: folder.id,
      folderName: '我的文档',
      folderPath: ['我的文档'],
      source: 'file',
      uploaderName: '超级管理员',
    });

    // 关键词（忽略大小写 + 字面通配符转义）
    await uploadOne(adminToken, { source: 'file', folderId: String(folder.id) }, '100%计划.CSV', 'pct');
    const keywordRes = await listFiles({ folderId: folder.id, keyword: '报告' });
    expect(keywordRes.body.data.total).toBe(1);
    expect(keywordRes.body.data.list[0].name).toBe('季度报告.txt');
    const escapedRes = await listFiles({ folderId: folder.id, keyword: '%' });
    expect(escapedRes.body.data.total).toBe(1);
    expect(escapedRes.body.data.list[0].name).toBe('100%计划.CSV');
    const caseInsensitive = await listFiles({ folderId: folder.id, keyword: 'txt' });
    expect(caseInsensitive.body.data.total).toBe(1);

    // 其他文件夹为空（按文件夹过滤）
    const otherFolder = (await createFolder('空文件夹')).body.data as FolderItemBody;
    const emptyRes = await listFiles({ folderId: otherFolder.id });
    expect(emptyRes.body.data).toMatchObject({ list: [], total: 0 });

    // 非法参数
    const badFolder = await listFiles({ folderId: 'abc' });
    expect(badFolder.status).toBe(400);
    const missingListFolder = await listFiles({ folderId: 999999 });
    expect(missingListFolder.status).toBe(404);
    const badPageSize = await listFiles({ pageSize: 15 });
    expect(badPageSize.status).toBe(400);
    const badPage = await listFiles({ page: 0 });
    expect(badPage.status).toBe(400);
  });

  test('文件列表分页：12 个文件按 10/页 切分，total 为过滤后总数', async () => {
    const folder = (await createFolder('分页夹')).body.data as FolderItemBody;
    const specs = Array.from({ length: 12 }, (_, index) => ({
      filename: `分页文件-${String(index + 1).padStart(2, '0')}.txt`,
      content: `content-${index}`,
      contentType: 'text/plain',
    }));
    const uploadRes = await uploadFiles(adminToken, { source: 'file', folderId: String(folder.id) }, specs);
    expect(uploadRes.status).toBe(200);
    expect((uploadRes.body.data as FileItemBody[]).length).toBe(12);

    const page1 = await listFiles({ folderId: folder.id, page: 1, pageSize: 10 });
    expect(page1.body.data).toMatchObject({ total: 12, page: 1, pageSize: 10 });
    expect(page1.body.data.list).toHaveLength(10);
    const page2 = await listFiles({ folderId: folder.id, page: 2, pageSize: 10 });
    expect(page2.body.data).toMatchObject({ total: 12, page: 2, pageSize: 10 });
    expect(page2.body.data.list).toHaveLength(2);
    const ids = new Set([...page1.body.data.list, ...page2.body.data.list].map((file) => file.id));
    expect(ids.size).toBe(12);
  });

  test('文件重命名、移动与下载（需登录且有 file-manage 权限）', async () => {
    await uploadOne(adminToken, { source: 'system' }, '归档示例.txt', 'archived');
    const folderA = (await createFolder('夹甲')).body.data as FolderItemBody;
    const folderB = (await createFolder('夹乙')).body.data as FolderItemBody;
    const file = await uploadOne(
      adminToken,
      { source: 'file', folderId: String(folderA.id) },
      '原始名称.txt',
      'download-body-content',
      'text/plain',
    );

    const renameRes = await withAuth(app.httpRequest().put(`/api/files/${file.id}`)).send({ name: '新名称.txt' });
    expect(renameRes.status).toBe(200);
    expect(renameRes.body.data).toMatchObject({ id: file.id, name: '新名称.txt', folderId: folderA.id });

    const emptyName = await withAuth(app.httpRequest().put(`/api/files/${file.id}`)).send({ name: '   ' });
    expect(emptyName.status).toBe(400);
    const renameMissing = await withAuth(app.httpRequest().put('/api/files/999999')).send({ name: 'x.txt' });
    expect(renameMissing.status).toBe(404);

    const moveRes = await withAuth(app.httpRequest().post(`/api/files/${file.id}/move`)).send({
      folderId: folderB.id,
    });
    expect(moveRes.status).toBe(200);
    expect(moveRes.body.data).toMatchObject({
      id: file.id,
      folderId: folderB.id,
      folderName: '夹乙',
      folderPath: ['夹乙'],
    });

    const listA = await listFiles({ folderId: folderA.id });
    expect(listA.body.data.total).toBe(0);
    const listB = await listFiles({ folderId: folderB.id });
    expect(listB.body.data.total).toBe(1);
    expect(listB.body.data.list[0].id).toBe(file.id);

    // 不能移动到归档文件夹；目标不存在 404
    const archiveLeaf = findNode(await fetchTree(), (node) => node.kind === 'system' && node.children.length === 0);
    expect(archiveLeaf).toBeTruthy();
    const moveToArchive = await withAuth(app.httpRequest().post(`/api/files/${file.id}/move`)).send({
      folderId: archiveLeaf!.id,
    });
    expect(moveToArchive.status).toBe(400);
    expect(moveToArchive.body.message).toContain('只读');
    const moveMissing = await withAuth(app.httpRequest().post(`/api/files/${file.id}/move`)).send({ folderId: 999999 });
    expect(moveMissing.status).toBe(404);
    const moveBad = await withAuth(app.httpRequest().post(`/api/files/${file.id}/move`)).send({ folderId: 'x' });
    expect(moveBad.status).toBe(400);

    // 下载：附件头 + 内容正确（文件名 UTF-8 编码）
    const download = await withAuth(app.httpRequest().get(`/api/files/${file.id}/download`));
    expect(download.status).toBe(200);
    expect(download.headers['content-disposition']).toContain('attachment');
    expect(download.headers['content-disposition']).toContain(encodeURIComponent('新名称.txt'));
    expect(download.headers['content-type']).toContain('text/plain');
    expect(download.text).toBe('download-body-content');

    const downloadMissing = await withAuth(app.httpRequest().get('/api/files/999999/download'));
    expect(downloadMissing.status).toBe(404);
  });

  test('软删文件：列表/下载/重命名/直链均失效，二次删除 404', async () => {
    const folder = (await createFolder('删除夹')).body.data as FolderItemBody;
    const file = await uploadOne(adminToken, { source: 'file', folderId: String(folder.id) }, '待删除.txt', 'bye');

    const before = await app.httpRequest().get(file.url);
    expect(before.status).toBe(200);

    const del = await withAuth(app.httpRequest().delete(`/api/files/${file.id}`));
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ code: 0, message: 'ok', data: null });

    const directAfter = await app.httpRequest().get(file.url);
    expect(directAfter.status).toBe(404);
    expect(directAfter.body).toMatchObject({ code: 404, data: null });

    const list = await listFiles({ folderId: folder.id });
    expect(list.body.data).toMatchObject({ list: [], total: 0 });
    const downloadAfter = await withAuth(app.httpRequest().get(`/api/files/${file.id}/download`));
    expect(downloadAfter.status).toBe(404);
    const renameAfter = await withAuth(app.httpRequest().put(`/api/files/${file.id}`)).send({ name: 'x.txt' });
    expect(renameAfter.status).toBe(404);
    const deleteAgain = await withAuth(app.httpRequest().delete(`/api/files/${file.id}`));
    expect(deleteAgain.status).toBe(404);
  });

  test('跨文件夹全局搜索：按文件名匹配可见文件并返回所在文件夹路径（跨用户文件夹与归档，排除软删）', async () => {
    const project = (await createFolder('项目资料')).body.data as FolderItemBody;
    const contract = (await createFolder('合同', project.id)).body.data as FolderItemBody;
    const expense = (await createFolder('报销')).body.data as FolderItemBody;
    const archiveFile = await uploadOne(adminToken, { source: 'system' }, '系统报告.txt', 'sys');
    await uploadOne(adminToken, { source: 'file', folderId: String(project.id) }, '季度报告.txt', 'a');
    await uploadOne(adminToken, { source: 'file', folderId: String(contract.id) }, '年度报告.txt', 'b');
    const deleted = await uploadOne(adminToken, { source: 'file', folderId: String(expense.id) }, '报告模板.docx', 'c');
    await uploadOne(adminToken, { source: 'file', folderId: String(expense.id) }, '无关.txt', 'd');
    await uploadOne(adminToken, { source: 'file', folderId: String(expense.id) }, '100%计划.CSV', 'e');

    const del = await withAuth(app.httpRequest().delete(`/api/files/${deleted.id}`));
    expect(del.status).toBe(200);

    const search = await withAuth(app.httpRequest().get('/api/files/search?keyword=报告'));
    expect(search.status).toBe(200);
    const body = search.body.data as FileListBody;
    expect(body).toMatchObject({ total: 3, page: 1, pageSize: 10 });
    expect(body.list).toHaveLength(3);
    const byName = new Map(body.list.map((file) => [file.name, file]));
    expect(byName.has('报告模板.docx')).toBe(false);
    expect(byName.has('无关.txt')).toBe(false);
    expect(byName.get('季度报告.txt')).toMatchObject({
      folderId: project.id,
      folderName: '项目资料',
      folderPath: ['项目资料'],
      source: 'file',
    });
    expect(byName.get('年度报告.txt')).toMatchObject({
      folderId: contract.id,
      folderName: '合同',
      folderPath: ['项目资料', '合同'],
    });
    const archivePath = byName.get('系统报告.txt')!.folderPath;
    expect(archivePath[0]).toBe('系统文件');
    expect(archivePath).toHaveLength(4);
    expect(archivePath[1]).toBe(String(new Date().getFullYear()));
    expect(byName.get('系统报告.txt')!.folderId).toBe(archiveFile.folderId);

    // 大小写不敏感与 LIKE 通配符字面转义
    const percent = await withAuth(app.httpRequest().get('/api/files/search?keyword=%25'));
    expect(percent.status).toBe(200);
    expect(percent.body.data).toMatchObject({ total: 1 });
    expect(percent.body.data.list[0].name).toBe('100%计划.CSV');
    const lower = await withAuth(app.httpRequest().get('/api/files/search?keyword=csv'));
    expect(lower.body.data.total).toBe(1);

    // 非法分页参数
    const badPage = await withAuth(app.httpRequest().get('/api/files/search?keyword=x&page=0'));
    expect(badPage.status).toBe(400);
    const badPageSize = await withAuth(app.httpRequest().get('/api/files/search?keyword=x&pageSize=15'));
    expect(badPageSize.status).toBe(400);
  });

  test('跨文件夹全局搜索分页：跨文件夹 12 个命中按 10/页 切分，且有 file-manage 权限的用户可用、无权限 403', async () => {
    const folderA = (await createFolder('搜索甲')).body.data as FolderItemBody;
    const folderB = (await createFolder('搜索乙')).body.data as FolderItemBody;
    const specsA = Array.from({ length: 6 }, (_, index) => ({
      filename: `批量-甲-${String(index + 1).padStart(2, '0')}.txt`,
      content: `a-${index}`,
      contentType: 'text/plain',
    }));
    const specsB = Array.from({ length: 6 }, (_, index) => ({
      filename: `批量-乙-${String(index + 1).padStart(2, '0')}.txt`,
      content: `b-${index}`,
      contentType: 'text/plain',
    }));
    expect((await uploadFiles(adminToken, { source: 'file', folderId: String(folderA.id) }, specsA)).status).toBe(200);
    expect((await uploadFiles(adminToken, { source: 'file', folderId: String(folderB.id) }, specsB)).status).toBe(200);

    const page1 = await withAuth(app.httpRequest().get('/api/files/search?keyword=批量'));
    expect(page1.status).toBe(200);
    const first = page1.body.data as FileListBody;
    expect(first).toMatchObject({ total: 12, page: 1, pageSize: 10 });
    expect(first.list).toHaveLength(10);
    const page2 = await withAuth(app.httpRequest().get('/api/files/search?keyword=批量&page=2'));
    const second = page2.body.data as FileListBody;
    expect(second).toMatchObject({ total: 12, page: 2, pageSize: 10 });
    expect(second.list).toHaveLength(2);
    const paths = new Map([...first.list, ...second.list].map((file) => [file.id, file.folderPath.join('/')]));
    expect(paths.size).toBe(12);
    for (const [id, path] of paths) {
      const folderId = [...first.list, ...second.list].find((file) => file.id === id)!.folderId;
      expect(path).toBe(folderId === folderA.id ? '搜索甲' : '搜索乙');
    }
    const bigPage = await withAuth(app.httpRequest().get('/api/files/search?keyword=批量&pageSize=20'));
    expect(bigPage.body.data).toMatchObject({ total: 12, page: 1, pageSize: 20 });

    // 拥有 file-manage 权限的非超管用户可用；无权限用户 403
    const manager = await createFileManager();
    const managerSearch = await withAuth(app.httpRequest().get('/api/files/search?keyword=批量'), manager.token);
    expect(managerSearch.status).toBe(200);
    expect((managerSearch.body.data as FileListBody).total).toBe(12);

    const roleId = await createRoleWithMenus('普通员工', [profileMenuId]);
    await createUser('search-user', [roleId]);
    const userToken = (await loginAs(app, 'search-user', 'bob-pass-1')).token;
    const denied = await withAuth(app.httpRequest().get('/api/files/search?keyword=批量'), userToken);
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ code: 403, data: null });
  });

  test('文件列表与全局搜索支持排序（名称升序 / 修改日期降序 / 大小降序），非法排序方式 400', async () => {
    const folder = (await createFolder('排序目录')).body.data as FolderItemBody;
    const fields = { source: 'file', folderId: String(folder.id) };
    // 上传顺序：b(10B) → c(30B) → a(20B)；id 递增决定默认（修改日期降序）顺序
    await uploadOne(adminToken, fields, 'b.txt', '0123456789', 'text/plain');
    await uploadOne(adminToken, fields, 'c.txt', '012345678901234567890123456789', 'text/plain');
    await uploadOne(adminToken, fields, 'a.txt', '01234567890123456789', 'text/plain');

    const namesOf = (body: FileListBody) => body.list.map((file) => file.name);

    // 默认（缺省/空串/date）按修改日期降序：最新上传在前
    const byDefault = await listFiles({ folderId: folder.id });
    expect(namesOf(byDefault.body.data)).toEqual(['a.txt', 'c.txt', 'b.txt']);
    const byDate = await listFiles({ folderId: folder.id, sort: 'date' });
    expect(namesOf(byDate.body.data)).toEqual(['a.txt', 'c.txt', 'b.txt']);
    const byEmpty = await listFiles({ folderId: folder.id, sort: '' });
    expect(namesOf(byEmpty.body.data)).toEqual(['a.txt', 'c.txt', 'b.txt']);

    const byName = await listFiles({ folderId: folder.id, sort: 'name' });
    expect(namesOf(byName.body.data)).toEqual(['a.txt', 'b.txt', 'c.txt']);
    const bySize = await listFiles({ folderId: folder.id, sort: 'size' });
    expect(namesOf(bySize.body.data)).toEqual(['c.txt', 'a.txt', 'b.txt']);

    // 全局搜索同样支持排序参数
    const searchByName = await withAuth(app.httpRequest().get('/api/files/search?keyword=txt&sort=name'));
    expect(searchByName.status).toBe(200);
    expect(namesOf(searchByName.body.data as FileListBody)).toEqual(['a.txt', 'b.txt', 'c.txt']);
    const searchBySize = await withAuth(app.httpRequest().get('/api/files/search?keyword=txt&sort=size'));
    expect(namesOf(searchBySize.body.data as FileListBody)).toEqual(['c.txt', 'a.txt', 'b.txt']);

    // 非法排序方式 400
    const badList = await listFiles({ folderId: folder.id, sort: 'mtime' });
    expect(badList.status).toBe(400);
    expect(badList.body.message).toBe('排序方式不正确');
    const badSearch = await withAuth(app.httpRequest().get('/api/files/search?keyword=txt&sort=mtime'));
    expect(badSearch.status).toBe(400);
    expect(badSearch.body.message).toBe('排序方式不正确');
  });

  test('文件列表与全局搜索支持列排序参数 sortField/sortOrder：默认 createdAt 倒序、白名单升降序、跨分页，非法字段/方向 400', async () => {
    const folder = (await createFolder('列排序目录')).body.data as FolderItemBody;
    const fields = { source: 'file', folderId: String(folder.id) };
    // 上传顺序：b(10B, text/plain) → c(30B, text/plain) → a(20B, text/csv) → d(5B, application/json)
    await uploadOne(adminToken, fields, 'b.txt', '0123456789', 'text/plain');
    await uploadOne(adminToken, fields, 'c.txt', '012345678901234567890123456789', 'text/plain');
    await uploadOne(adminToken, fields, 'a.txt', '01234567890123456789', 'text/csv');
    await uploadOne(adminToken, fields, 'd.txt', '01234', 'application/json');

    const namesOf = (body: FileListBody) => body.list.map((file) => file.name);

    // 默认（缺省/空串）：按创建时间倒序（最新在前，同秒按 id 倒序）
    expect(namesOf((await listFiles({ folderId: folder.id })).body.data)).toEqual(['d.txt', 'a.txt', 'c.txt', 'b.txt']);
    expect(namesOf((await listFiles({ folderId: folder.id, sortField: '', sortOrder: '' })).body.data)).toEqual([
      'd.txt',
      'a.txt',
      'c.txt',
      'b.txt',
    ]);
    // 显式默认参数等价默认顺序
    expect(
      namesOf((await listFiles({ folderId: folder.id, sortField: 'createdAt', sortOrder: 'desc' })).body.data),
    ).toEqual(['d.txt', 'a.txt', 'c.txt', 'b.txt']);
    expect(
      namesOf((await listFiles({ folderId: folder.id, sortField: 'createdAt', sortOrder: 'asc' })).body.data),
    ).toEqual(['b.txt', 'c.txt', 'a.txt', 'd.txt']);

    // 名称 / 大小 / 类型升序与降序（同值按 id 稳定兜底，方向随排序方向）
    expect(namesOf((await listFiles({ folderId: folder.id, sortField: 'name', sortOrder: 'asc' })).body.data)).toEqual([
      'a.txt',
      'b.txt',
      'c.txt',
      'd.txt',
    ]);
    expect(namesOf((await listFiles({ folderId: folder.id, sortField: 'name', sortOrder: 'desc' })).body.data)).toEqual(
      ['d.txt', 'c.txt', 'b.txt', 'a.txt'],
    );
    expect(namesOf((await listFiles({ folderId: folder.id, sortField: 'size', sortOrder: 'asc' })).body.data)).toEqual([
      'd.txt',
      'b.txt',
      'a.txt',
      'c.txt',
    ]);
    expect(namesOf((await listFiles({ folderId: folder.id, sortField: 'size', sortOrder: 'desc' })).body.data)).toEqual(
      ['c.txt', 'a.txt', 'b.txt', 'd.txt'],
    );
    expect(namesOf((await listFiles({ folderId: folder.id, sortField: 'mime', sortOrder: 'asc' })).body.data)).toEqual([
      'd.txt',
      'a.txt',
      'b.txt',
      'c.txt',
    ]);
    expect(namesOf((await listFiles({ folderId: folder.id, sortField: 'mime', sortOrder: 'desc' })).body.data)).toEqual(
      ['c.txt', 'b.txt', 'a.txt', 'd.txt'],
    );

    // 仅传字段时方向取默认 desc；仅传方向时字段取默认 createdAt
    expect(namesOf((await listFiles({ folderId: folder.id, sortField: 'size' })).body.data)).toEqual([
      'c.txt',
      'a.txt',
      'b.txt',
      'd.txt',
    ]);
    expect(namesOf((await listFiles({ folderId: folder.id, sortOrder: 'asc' })).body.data)).toEqual([
      'b.txt',
      'c.txt',
      'a.txt',
      'd.txt',
    ]);

    // 关键词过滤与排序组合
    const filtered = (await listFiles({ folderId: folder.id, keyword: 'txt', sortField: 'name', sortOrder: 'desc' }))
      .body.data;
    expect(filtered).toMatchObject({ total: 4 });
    expect(namesOf(filtered)).toEqual(['d.txt', 'c.txt', 'b.txt', 'a.txt']);

    // 全局搜索支持同样的排序参数
    const searchAsc = await withAuth(
      app.httpRequest().get('/api/files/search?keyword=txt&sortField=name&sortOrder=asc'),
    );
    expect(searchAsc.status).toBe(200);
    expect(namesOf(searchAsc.body.data as FileListBody)).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']);
    const searchDesc = await withAuth(
      app.httpRequest().get('/api/files/search?keyword=txt&sortField=size&sortOrder=desc'),
    );
    expect(searchDesc.status).toBe(200);
    expect(namesOf(searchDesc.body.data as FileListBody)).toEqual(['c.txt', 'a.txt', 'b.txt', 'd.txt']);

    // 新参数优先于资源管理器旧参数 sort（旧参数回归仍生效）
    const mixed = await listFiles({ folderId: folder.id, sortField: 'name', sortOrder: 'asc', sort: 'size' });
    expect(mixed.status).toBe(200);
    expect(namesOf(mixed.body.data)).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']);

    // 服务端排序作用于整个分页数据集（跨页）：另建 12 个文件，按名称升序/降序逐页取
    const pageFolder = (await createFolder('排序列分页目录')).body.data as FolderItemBody;
    await uploadFiles(
      adminToken,
      { source: 'file', folderId: String(pageFolder.id) },
      Array.from({ length: 12 }, (_, index) => ({
        filename: `n${String(index + 1).padStart(2, '0')}.txt`,
        content: 'x',
      })),
    );
    const ascPage1 = (
      await listFiles({ folderId: pageFolder.id, sortField: 'name', sortOrder: 'asc', page: 1, pageSize: 10 })
    ).body.data;
    expect(ascPage1).toMatchObject({ total: 12, page: 1, pageSize: 10 });
    expect(namesOf(ascPage1)).toEqual(Array.from({ length: 10 }, (_, i) => `n${String(i + 1).padStart(2, '0')}.txt`));
    const ascPage2 = (
      await listFiles({ folderId: pageFolder.id, sortField: 'name', sortOrder: 'asc', page: 2, pageSize: 10 })
    ).body.data;
    expect(namesOf(ascPage2)).toEqual(['n11.txt', 'n12.txt']);
    const descPage1 = (
      await listFiles({ folderId: pageFolder.id, sortField: 'name', sortOrder: 'desc', page: 1, pageSize: 10 })
    ).body.data;
    expect(namesOf(descPage1)).toEqual(Array.from({ length: 10 }, (_, i) => `n${String(12 - i).padStart(2, '0')}.txt`));
    const descPage2 = (
      await listFiles({ folderId: pageFolder.id, sortField: 'name', sortOrder: 'desc', page: 2, pageSize: 10 })
    ).body.data;
    expect(namesOf(descPage2)).toEqual(['n02.txt', 'n01.txt']);

    // 非法排序字段 / 方向返回 400
    const badCases: Array<{ query: Record<string, string>; message: string }> = [
      { query: { sortField: 'ghost', sortOrder: 'asc' }, message: '不支持的排序字段「ghost」' },
      { query: { sortField: 'uploaderName', sortOrder: 'asc' }, message: '不支持的排序字段「uploaderName」' },
      { query: { sortField: "name' OR 1=1 --", sortOrder: 'asc' }, message: '不支持的排序字段' },
      { query: { sortField: 'name', sortOrder: 'ASC' }, message: '不支持的排序方向' },
      { query: { sortField: 'name', sortOrder: 'up' }, message: '不支持的排序方向' },
    ];
    for (const item of badCases) {
      const res = await listFiles({ folderId: folder.id, ...item.query });
      expect(res.status, JSON.stringify(item.query)).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, JSON.stringify(item.query)).toContain(item.message);
      const searchRes = await withAuth(
        app.httpRequest().get(`/api/files/search?keyword=txt&${new URLSearchParams(item.query).toString()}`),
      );
      expect(searchRes.status, JSON.stringify(item.query)).toBe(400);
      expect(searchRes.body.message, JSON.stringify(item.query)).toContain(item.message);
    }
  });

  test('删除非空用户文件夹：递归软删子文件夹与文件（直链失效）；未知文件夹 404', async () => {
    const parent = (await createFolder('待删目录')).body.data as FolderItemBody;
    const child = (await createFolder('子目录', parent.id)).body.data as FolderItemBody;
    const parentFile = await uploadOne(adminToken, { source: 'file', folderId: String(parent.id) }, '父文件.txt', 'p');
    const childFile = await uploadOne(adminToken, { source: 'file', folderId: String(child.id) }, '子文件.txt', 'c');

    const del = await withAuth(app.httpRequest().delete(`/api/files/folders/${parent.id}`));
    expect(del.status).toBe(200);

    const tree = await fetchTree();
    expect(findNode(tree, (node) => node.id === parent.id || node.id === child.id)).toBeNull();

    for (const file of [parentFile, childFile]) {
      const direct = await app.httpRequest().get(file.url);
      expect(direct.status, file.name).toBe(404);
      const download = await withAuth(app.httpRequest().get(`/api/files/${file.id}/download`));
      expect(download.status, file.name).toBe(404);
    }
    const all = await listFiles({});
    expect(all.body.data.total).toBe(0);

    const delMissing = await withAuth(app.httpRequest().delete('/api/files/folders/999999'));
    expect(delMissing.status).toBe(404);
    const delBad = await withAuth(app.httpRequest().delete('/api/files/folders/abc'));
    expect(delBad.status).toBe(404);
  });
});
