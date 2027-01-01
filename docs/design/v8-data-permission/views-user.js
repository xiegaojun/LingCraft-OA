/* 页面 1：用户管理（UserTable + UserFormDialog 1:1 还原 + 三方案开关） */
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

  function formItem(label, required, contentHtml) {
    return `<div class="el-form-item">
      <label class="el-form-item__label">${required ? '<span class="req">*</span>' : ''}${esc(label)}</label>
      <div class="el-form-item__content">${contentHtml}</div>
    </div>`;
  }

  function inputHtml(value, placeholder, key, disabled, type) {
    return `<input class="el-input__inner" type="${type || 'text'}" value="${esc(value)}" placeholder="${esc(placeholder)}" data-draft="${esc(key)}" ${disabled ? 'disabled' : ''} autocomplete="off" />`;
  }

  function buildSourcesInfo(S, user, isNew) {
    if (isNew) {
      const own = Boolean(S.newUserSwitch);
      return {
        isSuperAdmin: false,
        isNew: true,
        username: '__new__',
        own,
        roles: [],
        depts: [],
        anyRole: false,
        anyDept: false,
        anyOn: own,
        restricted: own,
        sourceLabels: own ? ['自身'] : [],
      };
    }
    const r = data().userRestriction(S, user);
    return {
      isSuperAdmin: Boolean(user.isSuperAdmin),
      isNew: false,
      username: user.username,
      own: r.own,
      roles: r.roles,
      depts: r.depts,
      anyRole: Boolean(r.anyRole),
      anyDept: Boolean(r.anyDept),
      anyOn: Boolean(r.own || r.anyRole || r.anyDept),
      restricted: r.restricted,
      sourceLabels: r.sourceLabels || [],
    };
  }

  function userVariantHtml(S, info) {
    const { switchHtml, tagHtml } = ui();
    const swAct = info.isNew ? 'toggle-new-user-dp' : 'toggle-user-dp';
    const swId = info.isNew ? '__new__' : info.username;
    const effectiveOwn = info.isSuperAdmin ? false : info.own;

    if (S.variant === 'A') {
      let desc;
      if (info.isSuperAdmin) {
        desc = `<span class="dp-inline-desc is-exempt">超管 admin 不受数据权限限制</span>`;
      } else if (info.own) {
        desc = `<span class="dp-inline-desc is-on">已开启：仅能查看本人新建的数据</span>`;
      } else {
        desc = `<span class="dp-inline-desc">开启后仅能查看本人新建的数据</span>`;
      }
      return formItem(
        '数据权限',
        false,
        `<div class="dp-inline">${switchHtml({ checked: effectiveOwn, disabled: info.isSuperAdmin, act: swAct, id: swId })}${desc}</div>`,
      );
    }

    if (S.variant === 'B') {
      const stateTag = info.restricted ? tagHtml('仅本人', 'warning') : tagHtml('全部数据', 'info');
      let effectText;
      let effectClass = '';
      let dotClass = '';
      if (info.isSuperAdmin) {
        effectText = '超管豁免：admin 可查看全部数据';
        effectClass = 'is-exempt';
        dotClass = 'cyan';
      } else if (info.restricted) {
        effectText = '受限：仅可查看本人新建的数据';
        effectClass = 'is-on';
        dotClass = 'amber';
      } else {
        effectText = '不受限：可查看全部数据';
      }

      const chips = [];
      chips.push(`<span class="dp-chip ${effectiveOwn ? 'is-on' : ''}">自身开关（${effectiveOwn ? '已开' : '未开'}）</span>`);
      info.roles.forEach((r) => {
        chips.push(`<span class="dp-chip ${r.on ? 'is-on' : ''}">角色：${esc(r.name)}（${r.on ? '已开' : '未开'}）</span>`);
      });
      info.depts.forEach((d) => {
        chips.push(`<span class="dp-chip ${d.on ? 'is-on' : ''}">部门：${esc(d.name)}（${d.on ? '已开' : '未开'}）</span>`);
      });
      const noneInline = !info.anyOn && !info.isSuperAdmin ? '<span class="dp-none-inline">未开启任何限制</span>' : '';

      const warn =
        !info.isSuperAdmin && !info.own && (info.anyRole || info.anyDept)
          ? `<div class="dp-card-warn">提示：自身开关未开，因所属角色或部门已开启，该用户当前仍受数据权限限制</div>`
          : '';

      return `<div class="dp-form-block">
        <div class="dp-card ${info.restricted ? 'is-restricted' : ''}" data-testid="dp-card">
          <div class="dp-card-head">
            <div class="dp-card-head-left">
              <span class="dp-card-title">数据权限</span>
              <span class="dp-card-sub">仅查看本人新建数据</span>
            </div>
            <div class="dp-card-right">
              ${stateTag}
              ${switchHtml({ checked: effectiveOwn, disabled: info.isSuperAdmin, act: swAct, id: swId })}
            </div>
          </div>
          <div class="dp-card-line">
            <span class="dp-card-k">当前实际生效</span>
            <div style="flex:1;min-width:0;display:flex;align-items:center;justify-content:space-between;gap:8px">
              <span class="dp-effect-text ${effectClass}"><i class="dp-dot ${dotClass}"></i>${esc(effectText)}</span>
              ${noneInline}
            </div>
          </div>
          <div class="dp-card-line">
            <span class="dp-card-k">生效来源</span>
            <div class="dp-chips">${chips.join('')}</div>
          </div>
          ${warn}
          <div class="dp-card-foot">不影响看板统计；参与审批/被抄送的流程记录仍可查看</div>
        </div>
      </div>`;
    }

    // 方案 C：状态摘要横条 + 可折叠 3 行说明
    let leftHtml;
    let dotCls = '';
    if (info.isSuperAdmin) {
      leftHtml = `<span class="dp-summary-strong">超管豁免</span><span class="dp-summary-rest">· admin 可查看全部数据</span>`;
    } else if (!info.restricted) {
      leftHtml = `<span class="dp-summary-strong">数据权限未开启</span><span class="dp-summary-rest">· 可查看全部数据</span>`;
    } else if (info.own) {
      dotCls = 'amber';
      leftHtml = `<span class="dp-summary-strong is-on">仅看本人新建</span><span class="dp-summary-rest">· 来源：${esc(info.sourceLabels.join(' / '))}</span>`;
    } else {
      dotCls = 'amber';
      leftHtml = `<span class="dp-summary-strong is-on">仅看本人新建</span><span class="dp-summary-inherit">· 受角色/部门继承限制</span>`;
    }

    const expandBtn = info.isSuperAdmin
      ? ''
      : `<button type="button" class="dp-expand-btn" data-act="toggle-c-expand">${S.dpExpanded ? '收起说明 ▴' : '展开说明 ▾'}</button>`;

    const detail =
      S.dpExpanded && !info.isSuperAdmin
        ? `<div class="dp-summary-detail">
            <div>规则：自身、角色或直属部门任一开启即受限，实时计算</div>
            <div>来源：自身${info.own ? '已开' : '未开'} · 角色${info.anyRole ? '已开' : '未开'} · 直属部门${info.anyDept ? '已开' : '未开'}</div>
            <div>豁免：超管 admin、看板统计、流程参与人只读不受影响</div>
          </div>`
        : '';

    return `<div class="dp-summary-wrap">
      <div class="dp-summary-bar ${info.restricted ? 'is-active' : ''}">
        <div class="dp-summary-left"><i class="dp-dot ${dotCls}"></i>${leftHtml}</div>
        <div class="dp-summary-right">
          ${expandBtn}
          ${switchHtml({ checked: effectiveOwn, disabled: info.isSuperAdmin, act: swAct, id: swId })}
        </div>
      </div>
      ${detail}
    </div>`;
  }

  function renderUserDialog(S) {
    if (!S.userDialogOpen) return '';
    const isNew = S.editUserKey === 'new';
    const user = isNew ? null : data().USERS.find((u) => u.username === S.editUserKey) || data().USERS[0];
    const isAdmin = Boolean(user && user.isSuperAdmin);
    const dk = `user:${isNew ? 'new' : user.username}:`;

    const name = ui().draftVal(S, dk + 'name', isNew ? '' : user.name);
    const username = ui().draftVal(S, dk + 'username', isNew ? '' : user.username);
    const idCard = ui().draftVal(S, dk + 'idCard', isNew ? '' : user.idCard || '');
    const phone = ui().draftVal(S, dk + 'phone', isNew ? '' : user.phone || '');
    const email = ui().draftVal(S, dk + 'email', isNew ? '' : user.email || '');

    const deptNames = isNew ? [] : user.deptNames;
    const primaryDept = isNew ? '' : user.primaryDept;
    const roleNames = isNew ? [] : user.roleNames;

    const deptTags = deptNames.length
      ? deptNames
          .map((d) => ui().tagHtml(d === primaryDept ? `${d}（主）` : d, d === primaryDept ? 'warning' : 'info'))
          .join('')
      : '<span class="picker-placeholder">点击选择部门（可多选）</span>';
    const primarySelect = deptNames.length
      ? `<div class="el-select primary-dept-select" data-act="proto-tip" data-msg="原型提示：主部门下拉选择保持不变">
          <div class="el-select__wrapper"><span>${esc(primaryDept)}</span><span class="el-select__suffix">${ui().icon('chevronDown', 13)}</span></div>
        </div>`
      : '';

    const roleTags = roleNames.length
      ? roleNames.map((r) => ui().tagHtml(r, 'info')).join('')
      : '<span class="picker-placeholder">点击选择角色（可多选，权限取并集）</span>';

    const deptContent = `<div class="picker-field">
        <div class="picker-trigger" data-act="proto-tip" data-msg="原型提示：部门多选弹窗不在本原型范围">${deptTags}</div>
        ${primarySelect}
      </div>`;
    const roleContent = `<div class="picker-field">
        <div class="picker-trigger" data-act="proto-tip" data-msg="原型提示：角色选择弹窗不在本原型范围">${roleTags}</div>
      </div>`;

    const pwdItem = isNew
      ? formItem('密码', true, inputHtml(ui().draftVal(S, dk + 'password', ''), '6-64 个字符', dk + 'password', false, 'password'))
      : '';

    const info = buildSourcesInfo(S, user, isNew);
    const dpHtml = userVariantHtml(S, info);

    const hint = isAdmin
      ? '内置超管 admin 不可修改账号、不可停用、不可删除；admin 绕过所有权限校验，不受角色限制。'
      : '账号全局唯一；停用后该用户无法登录。已停用用户可在此重新启用；用户权限为其全部角色权限的并集。';

    const body = `<form class="el-form" style="--label-w:84px" data-testid="user-form" onsubmit="return false">
        ${formItem('姓名', true, inputHtml(name, '请输入姓名', dk + 'name'))}
        ${formItem('账号', true, inputHtml(username, '请输入账号（输入姓名可自动生成拼音）', dk + 'username', isAdmin))}
        ${pwdItem}
        ${formItem('身份证号', false, inputHtml(idCard, '选填，18 位身份证号', dk + 'idCard'))}
        ${formItem('部门', false, deptContent)}
        ${formItem('角色', false, roleContent)}
        ${formItem('手机', false, inputHtml(phone, '选填', dk + 'phone'))}
        ${formItem('邮箱', false, inputHtml(email, '选填', dk + 'email'))}
        ${dpHtml}
        <p class="dialog-hint" style="margin-left:84px">${esc(hint)}</p>
      </form>`;

    return `<div class="window-overlay" data-testid="user-dialog-overlay">
      <div class="el-dialog" role="dialog" aria-modal="true" aria-label="${isNew ? '新增用户' : '编辑用户'}" style="width:560px" data-testid="user-dialog">
        <div class="el-dialog__header">
          <h3 class="el-dialog__title">${isNew ? '新增用户' : '编辑用户'}</h3>
          <button type="button" class="el-dialog__headerbtn" data-act="user-close-dialog" aria-label="关闭弹窗">${ui().icon('close', 15)}</button>
        </div>
        <div class="el-dialog__body">${body}</div>
        <div class="el-dialog__footer">
          <button type="button" class="el-button" data-act="user-close-dialog" data-testid="user-form-cancel">取消</button>
          <button type="button" class="el-button el-button--primary" data-act="user-save" data-testid="user-form-submit">保存</button>
        </div>
      </div>
    </div>`;
  }

  function userPermCell(S, user) {
    if (S.variant !== 'B') return '';
    const r = data().userRestriction(S, user);
    if (r.exempt) {
      return `<div class="b-perm-cell">${ui().tagHtml('全部', 'info')}<span class="b-perm-src">超管豁免</span></div>`;
    }
    if (r.restricted) {
      return `<div class="b-perm-cell">${ui().tagHtml('仅本人', 'warning')}<span class="b-perm-src">${esc(r.sourceLabels.join('、'))}</span></div>`;
    }
    return `<div class="b-perm-cell">${ui().tagHtml('全部', 'info')}</div>`;
  }

  function renderUserTable(S) {
    const kw = String(S.userKeyword || '').trim().toLowerCase();
    const deleted = S.userDeleted || [];
    const rows = data().USERS.filter((u) => {
      if (deleted.includes(u.username)) return false;
      if (!kw) return true;
      return [u.name, u.username, u.phone, u.email, u.deptNames.join(' '), u.roleNames.join(' ')]
        .join(' ')
        .toLowerCase()
        .includes(kw);
    });

    const checked = S.userChecked || [];
    const selectable = rows.filter((u) => !u.isSuperAdmin);
    const allChecked = selectable.length > 0 && selectable.every((u) => checked.includes(u.username));

    const cols = [
      { key: 'check', width: '42px', title: ui().checkboxHtml({ checked: allChecked, indeterminate: checked.length > 0 && !allChecked, act: 'user-select-all', label: '全选用户' }), center: true },
      { key: 'name', width: '92px', title: `姓名${sortCaret()}` },
      { key: 'username', width: '118px', title: `账号${sortCaret()}` },
      { key: 'depts', width: null, title: '部门' },
      { key: 'roles', width: '118px', title: '角色' },
    ];
    if (S.variant === 'B') {
      cols.push({ key: 'dp', width: '110px', title: '数据权限' });
    }
    cols.push(
      { key: 'phone', width: '114px', title: `手机${sortCaret()}` },
      { key: 'idCard', width: '166px', title: `身份证号${sortCaret()}` },
      { key: 'status', width: '72px', title: `状态${sortCaret()}`, center: true },
      { key: 'online', width: '88px', title: '是否在线', center: true },
      { key: 'actions', width: '228px', title: '操作', center: true },
    );

    const bodyRows = rows.length
      ? rows
          .map((u) => {
            const isChecked = checked.includes(u.username);
            const cells = {
              check: `<td class="align-center">${ui().checkboxHtml({ checked: isChecked, disabled: u.isSuperAdmin, act: 'user-check', id: u.username, label: `选择 ${u.name}` })}</td>`,
              name: `<td><span class="cell-strong">${esc(u.name)}</span></td>`,
              username: `<td><span class="cell-strong mono">${esc(u.username)}</span>${u.isSuperAdmin ? ' ' + ui().tagHtml('超管', 'warning') : ''}</td>`,
              depts: `<td><div class="cell-tags" title="${esc(u.deptNames.join('、'))}">${u.deptNames
                .map((d) => ui().tagHtml(d === u.primaryDept ? `${d}（主）` : d, d === u.primaryDept ? 'warning' : 'info'))
                .join('')}</div></td>`,
              roles: `<td><div class="cell-tags">${u.roleNames.map((r) => ui().tagHtml(r, 'info')).join('')}</div></td>`,
              dp: `<td>${userPermCell(S, u)}</td>`,
              phone: `<td class="mono">${esc(u.phone)}</td>`,
              idCard: `<td class="mono">${u.idCard ? esc(u.idCard) : '<span class="cell-muted">—</span>'}</td>`,
              status: `<td class="align-center">${ui().tagHtml(u.status === 'enabled' ? '启用' : '停用', u.status === 'enabled' ? 'success' : 'danger')}</td>`,
              online: `<td class="align-center">${ui().tagHtml(u.online ? '在线' : '离线', u.online ? 'success' : 'info')}</td>`,
              actions: `<td class="align-center"><div class="row-actions">
                <button type="button" class="el-button el-button--small el-button--primary is-link" data-act="user-edit" data-id="${u.username}">编辑</button>
                <button type="button" class="el-button el-button--small ${u.status === 'enabled' ? 'el-button--warning' : 'el-button--success'} is-link" data-act="user-toggle-status" data-id="${u.username}" ${u.isSuperAdmin && u.status === 'enabled' ? 'disabled title="内置超管不可停用"' : ''}>${u.status === 'enabled' ? '停用' : '启用'}</button>
                <button type="button" class="el-button el-button--small el-button--primary is-link" data-act="user-reset-pwd" data-id="${u.username}">重置密码</button>
                <button type="button" class="el-button el-button--small el-button--danger is-link" data-act="user-delete-row" data-id="${u.username}" ${u.isSuperAdmin ? 'disabled title="内置超管不可删除"' : ''}>删除</button>
              </div></td>`,
            };
            return `<tr>${cols.map((c) => cells[c.key]).join('')}</tr>`;
          })
          .join('')
      : `<tr><td colspan="${cols.length}" style="text-align:center;padding:26px;color:var(--lc-text-3)">暂无匹配的用户</td></tr>`;

    const colgroup = `<colgroup>${cols.map((c) => `<col ${c.width ? `style="width:${c.width}"` : ''} />`).join('')}</colgroup>`;
    const thead = `<thead><tr>${cols.map((c) => `<th class="${c.center ? 'align-center' : ''}">${c.title}</th>`).join('')}</tr></thead>`;

    const selectedCount = checked.filter((x) => !deleted.includes(x)).length;
    const batchDisabled = selectedCount === 0;

    return `<div class="manage-page" data-testid="user-manage-page">
      <header class="manage-toolbar">
        <div class="manage-toolbar-left">
          <div class="el-input is-small" style="width:240px"><input class="el-input__inner" placeholder="搜索账号/姓名/手机/邮箱/部门" value="${esc(ui().draftVal(S, 'userKeyword', ''))}" data-draft="userKeyword" data-enter-search="user" aria-label="搜索用户" /></div>
          <button type="button" class="el-button el-button--small" data-act="user-search">搜索</button>
          <button type="button" class="el-button el-button--small" data-act="user-reset-search">重置</button>
        </div>
        <div class="manage-toolbar-right">
          <button type="button" class="el-button el-button--danger el-button--small" data-act="user-batch-delete" ${batchDisabled ? 'disabled' : ''}>批量删除</button>
          <button type="button" class="el-button el-button--primary el-button--small" data-act="user-create" data-testid="user-create-btn">新增用户</button>
        </div>
      </header>
      <div class="lc-table-box">
        <div class="lc-table-wrap">
          <table class="lc-table" data-testid="user-table">
            ${colgroup}${thead}
            <tbody>${bodyRows}</tbody>
          </table>
        </div>
      </div>
      <footer class="list-footer">
        <div>
          ${
            selectedCount > 0
              ? `<span class="manage-summary">已选 ${selectedCount} 项 <button type="button" class="el-button el-button--small el-button--primary is-link" data-act="user-clear-checked">清除勾选</button></span>`
              : ''
          }
        </div>
        <div class="el-pagination">
          <span>共 ${rows.length} 条</span>
          <div class="el-select is-small" style="width:96px"><div class="el-select__wrapper"><span>10条/页</span><span class="el-select__suffix">${ui().icon('chevronDown', 12)}</span></div></div>
          <button type="button" class="page-btn" aria-label="上一页">‹</button>
          <button type="button" class="page-btn is-active" aria-label="第 1 页">1</button>
          <button type="button" class="page-btn" aria-label="下一页">›</button>
        </div>
      </footer>
    </div>`;
  }

  function renderPage(S) {
    return window.LC_SHELL.windowShellHtml({
      title: '用户管理',
      iconName: 'users',
      bodyHtml: renderUserTable(S),
      overlayHtml: renderUserDialog(S),
      maximized: S.maximized,
    });
  }

  function handleAction(act, el) {
    const S = window.LC_APP.getState();
    S.userChecked = S.userChecked || [];
    S.userDeleted = S.userDeleted || [];
    const id = el.getAttribute('data-id');

    switch (act) {
      case 'user-edit':
        S.editUserKey = id;
        S.userDialogOpen = true;
        window.LC_APP.clearDraftPrefix('user:');
        return true;
      case 'user-create':
        S.editUserKey = 'new';
        S.newUserSwitch = false;
        S.userDialogOpen = true;
        window.LC_APP.clearDraftPrefix('user:');
        return true;
      case 'user-close-dialog':
        S.userDialogOpen = false;
        return true;
      case 'user-save': {
        const isNew = S.editUserKey === 'new';
        const dk = `user:${isNew ? 'new' : S.editUserKey}:`;
        const name = String(window.LC_UI.draftVal(S, dk + 'name', '') || '').trim();
        const username = String(window.LC_UI.draftVal(S, dk + 'username', '') || '').trim();
        if (!name || (!isNew ? false : !username)) {
          window.LC_APP.toast('请填写必填项：姓名、账号');
          return true;
        }
        if (isNew) {
          const newUsername = data().USERS.some((u) => u.username === username) ? `${username}_${data().USERS.length}` : username;
          data().USERS.push({
            id: Date.now(),
            username: newUsername,
            name,
            idCard: String(S.drafts[dk + 'idCard'] || ''),
            deptNames: [],
            primaryDept: '',
            roleNames: [],
            phone: String(S.drafts[dk + 'phone'] || ''),
            email: String(S.drafts[dk + 'email'] || ''),
            status: 'enabled',
            online: false,
            isSuperAdmin: false,
          });
          S.userSwitches[newUsername] = Boolean(S.newUserSwitch);
          S.userDialogOpen = false;
          window.LC_APP.toast(`已新增用户「${name}」（内存模拟保存，开关随表单保存）`);
          return true;
        }
        const u = data().USERS.find((item) => item.username === S.editUserKey);
        if (u) {
          u.name = name || u.name;
          u.phone = String(window.LC_UI.draftVal(S, dk + 'phone', u.phone) || '');
          u.email = String(window.LC_UI.draftVal(S, dk + 'email', u.email) || '');
          u.idCard = String(window.LC_UI.draftVal(S, dk + 'idCard', u.idCard) || '');
          S.userDialogOpen = false;
          window.LC_APP.toast(`已保存用户「${u.name}」（原型内存模拟保存）`);
        }
        return true;
      }
      case 'toggle-user-dp':
        if (id && Object.prototype.hasOwnProperty.call(S.userSwitches, id)) {
          S.userSwitches[id] = !S.userSwitches[id];
        }
        return true;
      case 'toggle-new-user-dp':
        S.newUserSwitch = !S.newUserSwitch;
        return true;
      case 'toggle-c-expand':
        S.dpExpanded = !S.dpExpanded;
        return true;
      case 'user-search':
        S.userKeyword = String(S.drafts.userKeyword || '').trim();
        return true;
      case 'user-reset-search':
        S.userKeyword = '';
        delete S.drafts.userKeyword;
        return true;
      case 'user-check':
        if (S.userChecked.includes(id)) S.userChecked = S.userChecked.filter((x) => x !== id);
        else S.userChecked.push(id);
        return true;
      case 'user-select-all': {
        const visible = data().USERS.filter((u) => !u.isSuperAdmin && !S.userDeleted.includes(u.username));
        const allSelected = visible.length > 0 && visible.every((u) => S.userChecked.includes(u.username));
        S.userChecked = allSelected ? [] : visible.map((u) => u.username);
        return true;
      }
      case 'user-clear-checked':
        S.userChecked = [];
        return true;
      case 'user-batch-delete': {
        const targets = S.userChecked.filter((x) => x !== 'admin' && !S.userDeleted.includes(x));
        targets.forEach((x) => S.userDeleted.push(x));
        S.userChecked = [];
        window.LC_APP.toast(`已在内存中模拟删除 ${targets.length} 个用户`);
        return true;
      }
      case 'user-toggle-status': {
        const u = data().USERS.find((item) => item.username === id);
        if (u && !u.isSuperAdmin) {
          u.status = u.status === 'enabled' ? 'disabled' : 'enabled';
          window.LC_APP.toast(`用户「${u.name}」已${u.status === 'enabled' ? '启用' : '停用'}`);
        }
        return true;
      }
      case 'user-reset-pwd': {
        const u = data().USERS.find((item) => item.username === id);
        window.LC_APP.toast(`原型提示：重置「${u ? u.name : id}」密码不在本原型演示范围`);
        return true;
      }
      case 'user-delete-row': {
        const u = data().USERS.find((item) => item.username === id);
        if (u && !u.isSuperAdmin && !S.userDeleted.includes(id)) {
          S.userDeleted.push(id);
          window.LC_APP.toast(`已在内存中模拟删除用户「${u.name}」`);
        }
        return true;
      }
      default:
        return false;
    }
  }

  window.LC_USER_VIEW = { renderPage, handleAction };
})();
