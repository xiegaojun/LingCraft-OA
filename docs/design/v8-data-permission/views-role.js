/* 页面 2：角色管理（窗口内根标签 RoleTable + 子标签 RoleEditor） */
/* global window */
(function () {
  'use strict';

  function ui() {
    return window.LC_UI;
  }
  function data() {
    return window.LC_DATA;
  }
  function esc(v) {
    return ui().esc(v);
  }

  function sortCaret() {
    return `<span class="th-sort" aria-hidden="true"><svg width="8" height="10" viewBox="0 0 8 10"><path d="M4 1L7.2 4.2H0.8z" fill="currentColor"/><path d="M4 9L0.8 5.8h6.4z" fill="currentColor" opacity="0.65"/></svg></span>`;
  }

  function currentRoleInfo(S) {
    const isNew = S.editingRoleId === 'new';
    if (isNew) {
      return { isNew: true, id: 'new', name: '', remark: '', userCount: 0, on: Boolean(S.newRoleSwitch) };
    }
    const role = data().roleById(S.editingRoleId);
    return {
      isNew: false,
      id: role.id,
      name: role.name,
      remark: role.remark || '',
      userCount: role.userCount,
      on: data().getRoleSwitch(S, role.name),
    };
  }

  function renderRoleTable(S) {
    const kw = String(S.roleKeyword || '').trim().toLowerCase();
    const rows = data().ROLES.filter((r) => !kw || `${r.name} ${r.remark}`.toLowerCase().includes(kw));

    const cols = [
      { key: 'name', width: '150px', title: `角色名称${sortCaret()}` },
      { key: 'remark', width: null, title: `备注${sortCaret()}` },
    ];
    if (S.variant === 'B') {
      cols.push({ key: 'dp', width: '108px', title: '数据权限', center: true });
    }
    cols.push(
      { key: 'menus', width: '112px', title: '菜单权限', center: true },
      { key: 'buttons', width: '112px', title: '按钮权限', center: true },
      { key: 'users', width: '96px', title: '引用用户', center: true },
      { key: 'actions', width: '140px', title: '操作', center: true },
    );

    const bodyRows = rows
      .map((r) => {
        const on = data().getRoleSwitch(S, r.name);
        const nameCell =
          S.variant === 'C' && on
            ? `<div class="role-name-cell"><span class="role-name">${esc(r.name)}</span>${ui().shieldHtml()}</div>`
            : `<span class="role-name">${esc(r.name)}</span>`;
        const cells = {
          name: `<td>${nameCell}</td>`,
          remark: `<td title="${esc(r.remark)}">${r.remark ? esc(r.remark) : '<span class="cell-muted">—</span>'}</td>`,
          dp: `<td class="align-center">${ui().tagHtml(on ? '开启' : '关闭', on ? 'warning' : 'info')}</td>`,
          menus: `<td class="align-center">${r.menuCount} 个菜单</td>`,
          buttons: `<td class="align-center">${r.buttonCount} 个按钮</td>`,
          users: `<td class="align-center" title="${r.userCount > 0 ? '角色已分配给用户，不可删除' : ''}">${r.userCount}</td>`,
          actions: `<td class="align-center"><div class="row-actions">
            <button type="button" class="el-button el-button--small el-button--primary is-link" data-act="role-edit" data-id="${r.id}" data-testid="role-edit-btn">编辑</button>
            <button type="button" class="el-button el-button--small el-button--danger is-link" data-act="role-delete" data-id="${r.id}">删除</button>
          </div></td>`,
        };
        return `<tr>${cols.map((c) => cells[c.key]).join('')}</tr>`;
      })
      .join('');

    const colgroup = `<colgroup>${cols.map((c) => `<col ${c.width ? `style="width:${c.width}"` : ''} />`).join('')}</colgroup>`;
    const thead = `<thead><tr>${cols.map((c) => `<th class="${c.center ? 'align-center' : ''}">${c.title}</th>`).join('')}</tr></thead>`;

    return `<div class="manage-page" data-testid="role-manage-page">
      <header class="manage-toolbar">
        <div class="manage-toolbar-left">
          <div class="el-input is-small" style="width:240px"><input class="el-input__inner" placeholder="搜索角色名称/备注" value="${esc(ui().draftVal(S, 'roleKeyword', ''))}" data-draft="roleKeyword" data-enter-search="role" aria-label="搜索角色" /></div>
          <button type="button" class="el-button el-button--small" data-act="role-search">搜索</button>
          <button type="button" class="el-button el-button--small" data-act="role-reset-search">重置</button>
        </div>
        <div class="manage-toolbar-right">
          <button type="button" class="el-button el-button--primary el-button--small" data-act="role-create" data-testid="role-create-btn">新增角色</button>
        </div>
      </header>
      <div class="lc-table-box">
        <div class="lc-table-wrap">
          <table class="lc-table" data-testid="role-table">
            ${colgroup}${thead}
            <tbody>${bodyRows || `<tr><td colspan="${cols.length}" style="text-align:center;padding:24px;color:var(--lc-text-3)">暂无匹配的角色</td></tr>`}</tbody>
          </table>
        </div>
      </div>
      <footer class="list-footer">
        <span></span>
        <div class="el-pagination">
          <span>共 ${rows.length} 条</span>
          <div class="el-select is-small" style="width:96px"><div class="el-select__wrapper"><span>10条/页</span><span class="el-select__suffix">${ui().icon('chevronDown', 12)}</span></div></div>
          <button type="button" class="page-btn" aria-label="上一页">‹</button>
          <button type="button" class="page-btn is-active">1</button>
          <button type="button" class="page-btn" aria-label="下一页">›</button>
        </div>
      </footer>
    </div>`;
  }

  function renderPermissionTree(S, roleKey) {
    const checkedList = S.grantChecked[roleKey] || [];
    return data().PERMISSION_TREE.map((menu) => {
      const codes = menu.children.map((c) => c.code);
      const checkedCount = codes.filter((c) => checkedList.includes(c)).length;
      const allOn = checkedCount === codes.length && codes.length > 0;
      const ind = checkedCount > 0 && !allOn;
      const head = `<div class="grant-tree-node grant-menu-node">
        ${ui().checkboxHtml({ checked: allOn, indeterminate: ind, act: 'grant-toggle-menu', id: menu.id, label: menu.name })}
        <span style="display:inline-flex;color:var(--lc-signal-text)">${ui().icon(menu.icon, 15)}</span>
        <span class="grant-menu-name">${esc(menu.name)}</span>
        <span class="grant-node-meta">${menu.children.length} 个按钮</span>
      </div>`;
      const children = menu.children
        .map(
          (c) => `<div class="grant-tree-node grant-button-node">
            ${ui().checkboxHtml({ checked: checkedList.includes(c.code), act: 'grant-toggle-btn', id: c.code, label: `${c.label}（${c.code}）` })}
            <span class="grant-button-label">${esc(c.label)}</span>
            <code class="permission-code">${esc(c.code)}</code>
            <span class="grant-button-type">${esc(c.type)}</span>
          </div>`,
        )
        .join('');
      return head + children;
    }).join('');
  }

  function roleVariantFormHtml(S, info) {
    if (S.variant === 'A') {
      return `<div class="el-form-item">
        <label class="el-form-item__label">数据权限</label>
        <div class="el-form-item__content">
          <div class="dp-inline">
            ${ui().switchHtml({ checked: info.on, act: 'toggle-role-dp', id: info.id })}
            <span class="dp-inline-desc ${info.on ? 'is-on' : ''}">开启后拥有该角色的用户仅可见本人新建数据</span>
          </div>
        </div>
      </div>`;
    }
    if (S.variant === 'B') {
      const impact = info.isNew
        ? '开启后，引用该角色的用户仅能查看本人新建数据（任一角色开启即受限，即时生效）'
        : `开启后，引用该角色的 ${info.userCount} 名用户仅能查看本人新建数据（任一角色开启即受限，即时生效）`;
      return `<div class="el-form-item">
        <label class="el-form-item__label">数据权限</label>
        <div class="el-form-item__content">
          <div class="dp-card ${info.on ? 'is-restricted' : ''}" data-testid="role-dp-card">
            <div class="dp-card-head">
              <div class="dp-card-head-left">
                <span class="dp-card-title">数据权限</span>
                <span class="dp-card-sub">${info.on ? '已开启 · 仅本人新建数据' : '默认关闭 · 全部业务数据'}</span>
              </div>
              <div class="dp-card-right">${ui().switchHtml({ checked: info.on, act: 'toggle-role-dp', id: info.id })}</div>
            </div>
            <div style="font-size:12px;color:var(--lc-text-2);line-height:1.5">${esc(impact)}</div>
            <div class="dp-card-foot">不影响看板统计与自定义 API 视图；流程参与人仍可只读查看；沿用现有「编辑角色」权限</div>
          </div>
        </div>
      </div>`;
    }
    return '';
  }

  function renderRoleEditor(S) {
    const info = currentRoleInfo(S);
    const roleKey = info.id;
    const name = ui().draftVal(S, `role:${roleKey}:name`, info.name);
    const remark = ui().draftVal(S, `role:${roleKey}:remark`, info.remark);

    const dpFormHtml = roleVariantFormHtml(S, info);
    const impactFooter = info.isNew ? '' : ` · 引用该角色的 ${info.userCount} 人即时生效`;

    const footer =
      S.variant === 'C'
        ? `<footer class="editor-footer is-dp-bar" data-testid="role-editor-footer">
            <div class="dp-footer-left">
              ${ui().switchHtml({ checked: info.on, act: 'toggle-role-dp', id: info.id })}
              <span class="dp-footer-title">数据权限</span>
              <span class="dp-footer-desc">仅看本人新建数据${esc(impactFooter)}</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex:none">
              <button type="button" class="el-button" data-act="role-cancel" data-testid="role-form-cancel">取消</button>
              <button type="button" class="el-button el-button--primary" data-act="role-save" data-testid="role-form-submit">保存</button>
            </div>
          </footer>`
        : `<footer class="editor-footer">
            <button type="button" class="el-button" data-act="role-cancel" data-testid="role-form-cancel">取消</button>
            <button type="button" class="el-button el-button--primary" data-act="role-save" data-testid="role-form-submit">保存</button>
          </footer>`;

    return `<div class="role-editor" data-testid="role-editor">
      <form class="role-editor-form el-form" style="--label-w:132px" data-testid="role-form" onsubmit="return false">
        <div class="el-form-item">
          <label class="el-form-item__label"><span class="req">*</span>角色名称</label>
          <div class="el-form-item__content"><input class="el-input__inner" value="${esc(name)}" placeholder="请输入角色名称" maxlength="64" data-draft="role:${esc(roleKey)}:name" /></div>
        </div>
        <div class="el-form-item">
          <label class="el-form-item__label">备注</label>
          <div class="el-form-item__content"><input class="el-input__inner" value="${esc(remark)}" placeholder="选填" maxlength="255" data-draft="role:${esc(roleKey)}:remark" /></div>
        </div>
        ${dpFormHtml}
        <div class="el-form-item grant-form-item">
          <label class="el-form-item__label">菜单与按钮权限</label>
          <div class="el-form-item__content">
            <div class="grant-section" data-testid="role-grant-options">
              <div class="grant-tree" data-testid="role-grant-tree">${renderPermissionTree(S, roleKey)}</div>
            </div>
          </div>
        </div>
      </form>
      <p class="editor-hint">用户权限为其全部角色菜单权限与按钮权限的并集；勾选按钮会自动勾选所属菜单，取消菜单会连带取消其下按钮；流程按钮面向任务处理人，不参与角色授权。</p>
      ${footer}
    </div>`;
  }

  function tabsHtml(S) {
    const info = S.editingRoleId === 'new' ? { isNew: true } : currentRoleInfo(S);
    const label = info.isNew ? '新增角色' : `编辑角色 — ${info.name}`;
    return `<div class="app-window-tab ${S.roleTab === 'list' ? 'is-active' : ''}" role="tab" aria-selected="${S.roleTab === 'list'}" tabindex="0" data-act="role-tab-root" data-testid="window-tab-root" data-tab-kind="root">
        <span class="app-window-tab-label">角色管理</span>
      </div>
      <div class="app-window-tab ${S.roleTab === 'editor' ? 'is-active' : ''}" role="tab" aria-selected="${S.roleTab === 'editor'}" tabindex="0" data-act="role-tab-editor" data-testid="window-tab" data-tab-kind="role-editor">
        <span class="app-window-tab-label">${esc(label)}</span>
        <button type="button" class="app-window-tab-close" data-act="role-close-tab" title="关闭标签页" aria-label="关闭标签页">✕</button>
      </div>`;
  }

  function renderPage(S) {
    const showEditor = S.roleEditorOpen && S.roleTab === 'editor';
    const info = S.editingRoleId === 'new' ? { isNew: true } : currentRoleInfo(S);
    const winTitle = showEditor ? (info.isNew ? '新增角色' : `编辑角色 — ${info.name}`) : '角色管理';
    return window.LC_SHELL.windowShellHtml({
      title: '角色管理',
      iconName: 'role',
      tabsHtml: S.roleEditorOpen ? tabsHtml(S) : '',
      bodyHtml: showEditor ? renderRoleEditor(S) : renderRoleTable(S),
      overlayHtml: '',
      maximized: S.maximized,
      winTitle,
    });
  }

  function currentGrantKey(S) {
    return S.editingRoleId === 'new' ? 'new' : data().roleById(S.editingRoleId).id;
  }

  function handleAction(act, el) {
    const S = window.LC_APP.getState();
    const id = el.getAttribute('data-id');

    switch (act) {
      case 'role-tab-root':
        S.roleTab = 'list';
        return true;
      case 'role-tab-editor':
        if (S.roleEditorOpen) S.roleTab = 'editor';
        return true;
      case 'role-close-tab':
      case 'role-cancel':
        S.roleEditorOpen = false;
        S.roleTab = 'list';
        return true;
      case 'role-create':
        S.editingRoleId = 'new';
        S.newRoleSwitch = false;
        S.roleEditorOpen = true;
        S.roleTab = 'editor';
        window.LC_APP.clearDraftPrefix('role:');
        return true;
      case 'role-edit':
        S.editingRoleId = id || 'sales';
        S.roleEditorOpen = true;
        S.roleTab = 'editor';
        window.LC_APP.clearDraftPrefix('role:');
        return true;
      case 'role-delete': {
        const r = data().roleById(id);
        if (r.userCount > 0) {
          window.LC_APP.toast(`角色「${r.name}」已被 ${r.userCount} 名用户引用，不可删除`);
        }
        return true;
      }
      case 'toggle-role-dp': {
        const targetId = id || currentGrantKey(S);
        if (targetId === 'sales') {
          S.roleOn = !S.roleOn;
        } else if (targetId === 'new') {
          S.newRoleSwitch = !S.newRoleSwitch;
        } else {
          const r = data().roleById(targetId);
          S.otherRoleOn[r.name] = !S.otherRoleOn[r.name];
        }
        return true;
      }
      case 'grant-toggle-menu': {
        const key = currentGrantKey(S);
        const list = S.grantChecked[key] || (S.grantChecked[key] = []);
        const menu = data().PERMISSION_TREE.find((m) => m.id === id);
        if (!menu) return true;
        const codes = menu.children.map((c) => c.code);
        const allOn = codes.every((c) => list.includes(c));
        if (allOn) {
          S.grantChecked[key] = list.filter((c) => !codes.includes(c));
        } else {
          codes.forEach((c) => {
            if (!list.includes(c)) list.push(c);
          });
        }
        return true;
      }
      case 'grant-toggle-btn': {
        const key = currentGrantKey(S);
        const list = S.grantChecked[key] || (S.grantChecked[key] = []);
        if (list.includes(id)) S.grantChecked[key] = list.filter((c) => c !== id);
        else list.push(id);
        return true;
      }
      case 'role-search':
        S.roleKeyword = String(S.drafts.roleKeyword || '').trim();
        return true;
      case 'role-reset-search':
        S.roleKeyword = '';
        delete S.drafts.roleKeyword;
        return true;
      case 'role-save': {
        const key = currentGrantKey(S);
        const name = String(window.LC_UI.draftVal(S, `role:${key}:name`, '') || '').trim();
        const remark = String(window.LC_UI.draftVal(S, `role:${key}:remark`, '') || '').trim();
        if (!name) {
          window.LC_APP.toast('请输入角色名称');
          return true;
        }
        if (key === 'new') {
          const newId = `role_${data().ROLES.length + 1}`;
          data().ROLES.push({
            id: newId,
            name,
            remark,
            menuCount: 5,
            buttonCount: (S.grantChecked.new || []).length,
            userCount: 0,
          });
          S.otherRoleOn[name] = Boolean(S.newRoleSwitch);
          window.LC_APP.toast(`角色「${name}」已创建（原型内存模拟）`);
        } else {
          const role = data().roleById(key);
          const oldName = role.name;
          role.name = name;
          role.remark = remark;
          if (oldName !== name) {
            data().USERS.forEach((u) => {
              u.roleNames = u.roleNames.map((n) => (n === oldName ? name : n));
            });
            if (key === 'sales') {
              S.salesRoleName = name;
            }
          }
          role.buttonCount = (S.grantChecked[key] || []).length;
          window.LC_APP.toast(`角色「${name}」已保存（原型内存模拟）`);
        }
        S.roleEditorOpen = false;
        S.roleTab = 'list';
        return true;
      }
      default:
        return false;
    }
  }

  window.LC_ROLE_VIEW = { renderPage, handleAction };
})();
