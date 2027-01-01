/* 页面 3：组织架构（部门树 + 编辑/新增部门 560px 弹窗） */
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

  function deptSwitchOn(S, dept, isNew) {
    if (isNew) return Boolean(S.newDeptSwitch);
    return data().getDeptSwitch(S, dept.name);
  }

  function renderOrgTree(S) {
    const rows = data()
      .DEPTS.map((d) => {
        const on = deptSwitchOn(S, d, false);
        const indent = d.depth * 28;
        const shield = S.variant === 'C' && on ? ui().shieldHtml() : '';
        const onlyOwnTag = S.variant === 'B' && on ? ` ${ui().tagHtml('仅本人', 'warning')}` : '';
        return `<div class="dept-node-row" data-dept-id="${d.id}">
          <span style="display:inline-block;width:${indent}px;flex:none"></span>
          <button type="button" class="dept-toggle" data-act="proto-tip" data-msg="原型提示：组织架构默认全部展开" aria-label="展开 ${esc(d.name)}">${ui().icon('chevronDown', 13)}</button>
          <div class="dept-node">
            <span class="dept-folder" aria-hidden="true">${ui().icon('folder', 15)}</span>
            <span class="dept-node-name">${esc(d.name)}${shield}</span>
            <span class="dept-node-sort">排序 ${d.sort}</span>
            <span class="dept-node-meta dept-node-leader">负责人：${d.leaders.length ? esc(d.leaders.join('、')) : '未设置'}</span>
            <span class="dept-node-meta dept-node-users">用户：${d.userCount}${onlyOwnTag}</span>
            <span class="dept-node-actions">
              <button type="button" class="el-button el-button--small is-link el-button--primary" data-act="org-node-users" data-id="${d.id}" data-testid="org-node-user">用户</button>
              <button type="button" class="el-button el-button--small is-link el-button--primary" data-act="org-node-add" data-id="${d.id}" data-testid="org-node-add">新增子部门</button>
              <button type="button" class="el-button el-button--small is-link el-button--primary" data-act="org-node-edit" data-id="${d.id}" data-testid="org-node-edit">编辑</button>
              <button type="button" class="el-button el-button--small is-link el-button--danger" data-act="org-node-delete" data-id="${d.id}" data-testid="org-node-delete">删除</button>
            </span>
          </div>
        </div>`;
      })
      .join('');

    return `<div class="manage-page" data-testid="org-manage-page">
      <header class="manage-toolbar">
        <span class="manage-summary" data-testid="org-summary">共 ${data().DEPTS.length} 个部门</span>
        <span class="org-drag-tip">拖拽到部门上调整上级（排末尾），拖到间隙调整同级排序</span>
        <button type="button" class="el-button el-button--primary el-button--small" data-act="org-create-root" data-testid="org-create-btn">新增部门</button>
      </header>
      <div class="org-tree-wrap">
        <div class="org-tree" data-testid="org-tree">${rows}</div>
      </div>
    </div>`;
  }

  function parentOptionsFor(S, dept, isNew) {
    const opts = [{ id: 0, label: '无（顶级部门）' }];
    data().DEPTS.forEach((d) => {
      if (!isNew && dept && (d.id === dept.id || d.parentId === dept.id)) return;
      const depthPrefix = d.depth > 0 ? `${'　'.repeat(d.depth)}└ ` : '';
      opts.push({ id: d.id, label: `${depthPrefix}${d.name}` });
    });
    return opts;
  }

  function selectedParentId(S, dept, isNew, opts) {
    const key = isNew ? 'new' : dept.id;
    if (S.drafts[`orgParent:${key}`] !== undefined) {
      const saved = S.drafts[`orgParent:${key}`];
      const found = opts.find((o) => String(o.id) === String(saved));
      if (found) return found.id;
    }
    const defaultId = isNew ? S.orgParentForNew || 0 : dept.parentId || 0;
    const foundDefault = opts.find((o) => String(o.id) === String(defaultId));
    return foundDefault ? foundDefault.id : 0;
  }

  function orgVariantHtml(S, dept, isNew, on) {
    const { switchHtml, tagHtml } = ui();
    if (S.variant === 'A') {
      return `<div class="el-form-item">
        <label class="el-form-item__label">数据权限</label>
        <div class="el-form-item__content">
          <div class="dp-inline">
            ${switchHtml({ checked: on, act: 'toggle-dept-dp', id: isNew ? 'new' : dept.id })}
            <span class="dp-inline-desc ${on ? 'is-on' : ''}">开启后本部门直属成员仅可见本人新建数据</span>
          </div>
        </div>
      </div>`;
    }
    if (S.variant === 'B') {
      const directCount = isNew ? 0 : dept.userCount;
      const countText = isNew
        ? '当前直属成员 0 人，保存部门后开启即时生效'
        : `当前直属成员 ${directCount} 人，开启后即时生效`;
      return `<div class="dp-form-block org-block">
        <div class="dp-card ${on ? 'is-restricted' : ''}" data-testid="dept-dp-card">
          <div class="dp-card-head">
            <div class="dp-card-head-left">
              <span class="dp-card-title">数据权限</span>
              <span class="dp-card-sub">部门级限制性开关</span>
            </div>
            <div class="dp-card-right">
              ${tagHtml(on ? '已开启' : '未开启', on ? 'warning' : 'info')}
              ${switchHtml({ checked: on, act: 'toggle-dept-dp', id: isNew ? 'new' : dept.id })}
            </div>
          </div>
          <div style="font-size:12px;color:var(--lc-text-2);line-height:1.5">仅作用于本部门直属成员（含兼任成员），不含下级子部门</div>
          <div style="font-size:12px;color:${on ? 'var(--lc-signal-text)' : 'var(--lc-text-3)'};font-weight:${on ? '500' : '400'}">${esc(countText)}</div>
          <div class="dp-card-foot">负责人若非直属成员不自动纳入；超管 admin 始终豁免；看板统计不受影响</div>
        </div>
      </div>`;
    }
    return `<div class="dp-banner ${on ? 'is-on' : ''}" data-testid="dept-dp-banner">
      <div class="dp-banner-top">
        <div class="dp-banner-left">
          ${switchHtml({ checked: on, act: 'toggle-dept-dp', id: isNew ? 'new' : dept.id })}
          <span class="dp-banner-title">部门数据权限</span>
        </div>
        <span class="dp-pill ${on ? 'is-on' : ''}">${on ? '已开启' : '未开启'}</span>
      </div>
      <div class="dp-banner-chips">
        <span class="dp-chip">含直属与兼任</span>
        <span class="dp-chip">不含下级部门</span>
        <span class="dp-chip">即时生效</span>
      </div>
    </div>`;
  }

  function renderOrgDialog(S) {
    if (!S.orgDialogOpen) return '';
    const isNew = S.editingDeptId === 'new';
    const dept = isNew ? null : data().deptById(S.editingDeptId);
    const key = isNew ? 'new' : dept.id;
    const dk = `org:${key}:`;
    const name = ui().draftVal(S, dk + 'name', isNew ? '' : dept.name);
    const defaultSort = isNew ? 10 : dept.sort;
    const sortVal = ui().draftVal(S, dk + 'sort', String(defaultSort));
    const leaders = isNew ? [] : dept.leaders;
    const on = deptSwitchOn(S, dept, isNew);

    const opts = parentOptionsFor(S, dept, isNew);
    const pid = selectedParentId(S, dept, isNew, opts);
    const curOpt = opts.find((o) => String(o.id) === String(pid)) || opts[0];

    const leaderTags = leaders.length
      ? leaders.map((l) => `<span class="el-tag el-tag--info el-tag--small">${esc(l)}<span class="tag-close" aria-hidden="true">×</span></span>`).join('')
      : '<span class="picker-placeholder">点击选择负责人（可多选）</span>';

    const sortInput = `<div class="el-input-number">
      <input class="el-input__inner" value="${esc(sortVal)}" data-draft="${dk}sort" aria-label="排序" />
      <div class="el-input-number__controls">
        <button type="button" class="el-input-number__btn" data-act="org-sort-step" data-value="10" aria-label="增加排序">${ui().icon('chevronUp', 11)}</button>
        <button type="button" class="el-input-number__btn" data-act="org-sort-step" data-value="-10" aria-label="减少排序">${ui().icon('chevronDown', 11)}</button>
      </div>
    </div>`;

    const body = `<form class="el-form" style="--label-w:88px" data-testid="org-form" onsubmit="return false">
      <div class="el-form-item">
        <label class="el-form-item__label"><span class="req">*</span>名称</label>
        <div class="el-form-item__content"><input class="el-input__inner" value="${esc(name)}" placeholder="请输入部门名称" maxlength="64" data-draft="${dk}name" /></div>
      </div>
      <div class="el-form-item">
        <label class="el-form-item__label">上级部门</label>
        <div class="el-form-item__content">
          <div class="el-select" data-act="org-cycle-parent" title="点击切换上级部门（原型模拟）">
            <div class="el-select__wrapper"><span>${esc(curOpt.label)}</span><span class="el-select__suffix">${ui().icon('chevronDown', 13)}</span></div>
          </div>
        </div>
      </div>
      <div class="el-form-item">
        <label class="el-form-item__label"><span class="req">*</span>排序</label>
        <div class="el-form-item__content">${sortInput}</div>
      </div>
      <div class="el-form-item">
        <label class="el-form-item__label">负责人</label>
        <div class="el-form-item__content">
          <div class="picker-trigger" data-act="proto-tip" data-msg="原型提示：负责人多选弹窗不在本原型范围">${leaderTags}</div>
        </div>
      </div>
      ${orgVariantHtml(S, dept, isNew, on)}
      <p class="dialog-hint" style="margin-left:88px">上级部门不可选择自身或自身的下级部门；拖拽树节点可调整上级或同级排序；部门下存在子部门或用户时不可删除。</p>
    </form>`;

    const titleHtml = isNew
      ? '新增部门'
      : `编辑部门 <span class="dialog-title-sub">— ${esc(dept.name)}</span>`;

    return `<div class="window-overlay" data-testid="org-dialog-overlay">
      <div class="el-dialog" role="dialog" aria-modal="true" aria-label="${isNew ? '新增部门' : `编辑部门 — ${esc(dept.name)}`}" style="width:560px" data-testid="org-dialog">
        <div class="el-dialog__header">
          <h3 class="el-dialog__title">${titleHtml}</h3>
          <button type="button" class="el-dialog__headerbtn" data-act="org-close-dialog" aria-label="关闭弹窗">${ui().icon('close', 15)}</button>
        </div>
        <div class="el-dialog__body">${body}</div>
        <div class="el-dialog__footer">
          <button type="button" class="el-button" data-act="org-close-dialog" data-testid="org-form-cancel">取消</button>
          <button type="button" class="el-button el-button--primary" data-act="org-save" data-testid="org-form-submit">保存</button>
        </div>
      </div>
    </div>`;
  }

  function renderPage(S) {
    return window.LC_SHELL.windowShellHtml({
      title: '组织架构',
      iconName: 'org',
      bodyHtml: renderOrgTree(S),
      overlayHtml: renderOrgDialog(S),
      maximized: S.maximized,
    });
  }

  function handleAction(act, el) {
    const S = window.LC_APP.getState();
    const id = el.getAttribute('data-id');

    switch (act) {
      case 'org-node-edit':
        S.editingDeptId = id || 'east';
        S.orgDialogOpen = true;
        window.LC_APP.clearDraftPrefix('org:');
        return true;
      case 'org-node-add':
        S.editingDeptId = 'new';
        S.newDeptSwitch = false;
        S.orgParentForNew = id || 0;
        S.orgDialogOpen = true;
        window.LC_APP.clearDraftPrefix('org:');
        return true;
      case 'org-create-root':
        S.editingDeptId = 'new';
        S.newDeptSwitch = false;
        S.orgParentForNew = 0;
        S.orgDialogOpen = true;
        window.LC_APP.clearDraftPrefix('org:');
        return true;
      case 'org-node-users':
        window.LC_APP.toast('原型提示：部门用户列表弹窗不在本原型范围');
        return true;
      case 'org-node-delete': {
        const d = data().deptById(id);
        window.LC_APP.toast(`部门「${d.name}」下存在子部门或用户（用户 ${d.userCount} 人），不可删除`);
        return true;
      }
      case 'org-close-dialog':
        S.orgDialogOpen = false;
        return true;
      case 'toggle-dept-dp': {
        const targetId = id || 'east';
        if (targetId === 'new') {
          S.newDeptSwitch = !S.newDeptSwitch;
          return true;
        }
        const d = data().deptById(targetId);
        if (d.name === '华东大区' && S.deptOn !== undefined && data().getDeptSwitch(S, '华东大区') === S.deptOn) {
          S.deptOn = !S.deptOn;
        } else {
          S.otherDeptOn[d.name] = !data().getDeptSwitch(S, d.name);
        }
        return true;
      }
      case 'org-cycle-parent': {
        const isNew = S.editingDeptId === 'new';
        const dept = isNew ? null : data().deptById(S.editingDeptId);
        const opts = parentOptionsFor(S, dept, isNew);
        const key = isNew ? 'new' : dept.id;
        const cur = selectedParentId(S, dept, isNew, opts);
        const idx = opts.findIndex((o) => String(o.id) === String(cur));
        const next = opts[(idx + 1) % opts.length];
        S.drafts[`orgParent:${key}`] = next.id;
        return true;
      }
      case 'org-sort-step': {
        const isNew = S.editingDeptId === 'new';
        const key = isNew ? 'new' : data().deptById(S.editingDeptId).id;
        const dk = `org:${key}:sort`;
        const cur = parseInt(S.drafts[dk] || (isNew ? 10 : data().deptById(key).sort), 10) || 0;
        const next = Math.max(0, cur + Number(el.getAttribute('data-value') || 0));
        S.drafts[dk] = String(next);
        return true;
      }
      case 'org-save': {
        const isNew = S.editingDeptId === 'new';
        const key = isNew ? 'new' : S.editingDeptId;
        const dk = `org:${key}:`;
        const name = String(window.LC_UI.draftVal(S, dk + 'name', '') || '').trim();
        const sort = parseInt(window.LC_UI.draftVal(S, dk + 'sort', '0'), 10) || 0;
        if (!name) {
          window.LC_APP.toast('请输入部门名称');
          return true;
        }
        const dept = isNew ? null : data().deptById(key);
        const opts = parentOptionsFor(S, dept, isNew);
        const pid = selectedParentId(S, dept, isNew, opts);
        if (isNew) {
          data().DEPTS.push({
            id: `dept_${data().DEPTS.length + 1}`,
            name,
            sort,
            parentId: pid || 0,
            leaders: [],
            userCount: 0,
            depth: pid === 0 ? 0 : pid === 'hq' ? 1 : 2,
          });
          S.otherDeptOn[name] = Boolean(S.newDeptSwitch);
          window.LC_APP.toast(`部门「${name}」已创建（原型内存模拟）`);
        } else {
          const oldName = dept.name;
          dept.name = name;
          dept.sort = sort;
          dept.parentId = pid || 0;
          if (oldName !== name) {
            data().USERS.forEach((u) => {
              u.deptNames = u.deptNames.map((n) => (n === oldName ? name : n));
              if (u.primaryDept === oldName) u.primaryDept = name;
            });
            if (oldName === '华东大区') {
              S.otherDeptOn[name] = S.deptOn;
            } else {
              S.otherDeptOn[name] = Boolean(S.otherDeptOn[oldName]);
            }
            delete S.otherDeptOn[oldName];
          }
          window.LC_APP.toast(`部门「${name}」已保存（原型内存模拟保存）`);
        }
        S.orgDialogOpen = false;
        return true;
      }
      default:
        return false;
    }
  }

  window.LC_ORG_VIEW = { renderPage, handleAction };
})();
