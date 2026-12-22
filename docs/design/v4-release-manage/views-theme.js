/* global window */
window.LC_THEME_VIEWS = (() => {
  function lum(hex) {
    const h = hex.replace('#', '');
    const c = [0, 2, 4].map((i) => {
      const v = parseInt(h.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  const ratio = (a, b) => ((Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)).toFixed(2);

  function themeBoard(S) {
    const dark = S.theme === 'dark';
    const C = dark
      ? {
          surface: '#1b212b',
          text: '#e6ebf2',
          text2: '#cdd6e2',
          hover: '#222a36',
          light9: '#312e2a',
          soft: '#3a332a',
          signal: '#f5a524',
          ink: '#0b0e14',
          sigText: '#f5a524',
        }
      : {
          surface: '#faf7f0',
          text: '#2a251c',
          text2: '#4c4538',
          hover: '#f0ebe0',
          light9: '#fef5e6',
          soft: '#f9e8cb',
          signal: '#f5a524',
          ink: '#1c1914',
          sigText: '#9c5800',
        };
    const r = (fg, bg) => `<span class="ratio-tag">对比度 ${ratio(fg, bg)}:1 ✓</span>`;
    const cell = (label, cls, fg, bg, extraStyle = '') =>
      `<div class="state-cell"><button class="${cls}" style="${extraStyle}">${label}</button>${r(fg, bg)}</div>`;
    const rowLabel = (t, sub) => `<div><div class="strong">${t}</div><div class="subline">${sub}</div></div>`;

    const matrixRows = [
      rowLabel('普通按钮', 'default：hover 文字用 --lc-text') +
        cell('保存草稿', 'btn', C.text2, C.surface) +
        cell('保存草稿', 'btn is-hover', C.text, C.light9) +
        cell('保存草稿', 'btn focus-ring', C.text2, C.surface) +
        '<div class="state-cell"><button class="btn" disabled>保存草稿</button><span class="ratio-tag" style="color:var(--lc-text-muted)">禁用态（WCAG 豁免）</span></div>',
      rowLabel('Primary 实心', '琥珀填充配深墨 --lc-ink') +
        cell('立即发布', 'btn primary', C.ink, C.signal) +
        cell('立即发布', 'btn primary is-hover', dark ? '#0b0e14' : '#0b0e14', '#f7b750') +
        cell('立即发布', 'btn primary focus-ring', C.ink, C.signal) +
        '<div class="state-cell"><button class="btn primary" disabled>立即发布</button><span class="ratio-tag" style="color:var(--lc-text-muted)">禁用态</span></div>',
      rowLabel('Primary Plain', '预览按钮属于此类') +
        cell('预览', 'btn plain-primary', C.sigText, C.surface) +
        cell('预览', 'btn plain-primary is-hover', C.ink, C.signal) +
        cell('预览', 'btn plain-primary focus-ring', C.sigText, C.surface) +
        '<div class="state-cell"><button class="btn plain-primary" disabled>预览</button><span class="ratio-tag" style="color:var(--lc-text-muted)">禁用态</span></div>',
      rowLabel('Text 文字按钮', '用于工具栏/行内轻操作') +
        cell('编辑配置', 'btn text-btn', C.text2, C.surface) +
        cell('编辑配置', 'btn text-btn is-hover', C.text, C.hover) +
        cell('编辑配置', 'btn text-btn focus-ring', C.text2, C.surface) +
        '<div class="state-cell"><button class="btn text-btn" disabled>编辑配置</button><span class="ratio-tag" style="color:var(--lc-text-muted)">禁用态</span></div>',
      rowLabel('Link 链接按钮', '琥珀文字用 --lc-signal-text') +
        cell('查看详情', 'btn link-btn', C.sigText, C.surface) +
        cell('查看详情', 'btn link-btn', C.sigText, C.soft, `background:${C.soft}`) +
        cell('查看详情', 'btn link-btn focus-ring', C.sigText, C.surface) +
        '<div class="state-cell"><button class="btn link-btn" disabled>查看详情</button><span class="ratio-tag" style="color:var(--lc-text-muted)">禁用态</span></div>',
      rowLabel('Danger 危险按钮', '物理删除/危险确认') +
        `<div class="state-cell"><button class="btn danger-solid">物理删除</button>${r(dark ? '#0b0e14' : '#ffffff', dark ? '#ef4444' : '#b4382e')}</div>` +
        `<div class="state-cell"><button class="btn danger-plain is-hover" style="background:${dark ? '#2a1a1e' : '#f5e1dd'}">物理删除</button>${r(dark ? '#fecaca' : '#b4382e', dark ? '#2a1a1e' : '#f5e1dd')}</div>` +
        cell('物理删除', 'btn danger-plain focus-ring', dark ? '#f87171' : '#b4382e', C.surface) +
        '<div class="state-cell"><button class="btn" disabled>物理删除</button><span class="ratio-tag" style="color:var(--lc-text-muted)">禁用态</span></div>',
    ].join('');

    const treeRow = (cls, label, badge, fg, bg) =>
      `<div class="tree-row ${cls}"><span style="color:var(--lc-signal-text)">▸</span><span>${label}</span>${badge || ''}<span class="grow"></span><span class="ratio-tag">${r(fg, bg)}</span></div>`;
    const treeSet = (title, firstName, secondName) => `
      <div class="tree-card">
        <div class="strong" style="margin-bottom:8px">${title}</div>
        ${treeRow('', secondName + '（普通节点）', '', C.text2, C.surface)}
        ${treeRow('s-hover', firstName + ' · 鼠标移入 hover', '<span class="badge">hover</span>', C.text, C.hover)}
        ${treeRow('s-focus', firstName + ' · 键盘聚焦 focus', '<span class="badge">focus</span>', C.text, C.hover)}
        ${treeRow('s-selected', firstName + ' · 失焦选中 is-current', '<span class="badge amber">selected</span>', C.text, C.soft)}
        ${treeRow('s-drop', '拖放落入目标目录（虚线框 + 浅底）', '<span class="badge amber">drop</span>', C.text, C.surface)}
        <div class="subline" style="margin-top:6px">hover / 选中 / 失焦选中 / 拖放态全部走显式令牌：不再出现实心黄底 + 浅灰字、也不再有黄色闪烁。</div>
      </div>`;

    const swatch = (title, desc, bg, fg, fgLabel) => `
      <div class="swatch"><div class="sw-top" style="background:${bg};color:${fg}">${fgLabel || 'Aa 样例文字'}</div><div class="sw-bottom"><b>${title}</b><br>${desc}<br>${r(fg, bg)}</div></div>`;
    const swatches = [
      swatch('--lc-signal', '仅实心填充/焦点环', C.signal, C.ink, '深墨文字'),
      swatch(
        '--lc-signal-text',
        dark ? '亮琥珀文字（深主题）' : '深琥珀文字（浅主题）',
        C.surface,
        C.sigText,
        '琥珀文字',
      ),
      swatch('选中浅底 soft-solid', '树/表格选中态', C.soft, C.text, '高对比选中文字'),
      swatch('primary-light-9', '按钮 hover 浅底阶梯', C.light9, C.text, '按钮 hover 文字'),
      swatch('--lc-hover-bg', '中性行/树 hover 背景', C.hover, C.text, '树 hover 文字'),
    ].join('');

    return `<div class="spec-sheet">
      <div class="spec-head">
        <div><h1>全局主题交互状态与对比度契约</h1><div class="muted">锁定「玄岩 · 哑光控制台」与「暖石纸白 · 经典哑光」 · 主色保留琥珀 · 修复 light-* 折叠导致的黄底看不见字</div></div>
        <div class="row"><span class="badge green">正文对比度 ≥ 4.5:1</span><span class="badge amber">遵循 ADR-0005 / 0006 / 0016</span><span class="badge">当前预览：${dark ? '深色 玄岩' : '浅色 暖石纸白'}</span></div>
      </div>
      <div class="spec-section">
        <h3>1. 按钮全变体 × 常态 / 鼠标移入 / 键盘聚焦 / 禁用（所有对比度数值为实时按色值计算）</h3>
        <div class="btn-matrix">
          <div class="matrix-head">按钮类型</div><div class="matrix-head">常态</div><div class="matrix-head">鼠标移入 Hover</div><div class="matrix-head">键盘聚焦 Focus</div><div class="matrix-head">禁用 Disabled</div>
          ${matrixRows}
        </div>
      </div>
      <div class="spec-section">
        <h3>2. 树节点与下拉选中态（文件管理树、组织架构树共用同一状态契约）</h3>
        <div class="tree-grid">${treeSet('文件管理 · 文件夹树', '业务文件 / 2026 / 12', '系统文件（归档只读）')}${treeSet('组织架构 · 部门树', '研发中心（负责人：张三 · 128 人）', '综合管理部')}</div>
      </div>
      <div class="spec-section" style="margin-bottom:0">
        <h3>3. 核心语义令牌实色验证（解决浅色下 #f5a524 直接当文字色仅 1.9:1 的问题）</h3>
        <div class="token-swatches">${swatches}</div>
      </div>
    </div>`;
  }

  const PI = {
    input: '<path d="M4 6h16M4 12h10M4 18h14"/>',
    textarea: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h10M7 12h10M7 16h6"/>',
    number: '<path d="M9 4L7 20M17 4l-2 16M4 9h16M3 15h16"/>',
    date: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
    select: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M15 10l2 2 2-2"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/>',
    dept: '<rect x="9" y="3" width="6" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v4M6 16v-4h12v4"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5M4 17v3h16v-3"/>',
    subform: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 9h18M9 9v11M15 9v11"/>',
    label: '<path d="M5 5h14M12 5v14"/>',
    card: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/>',
    cols: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  };
  const svg = (k) => `<span class="palette-icon"><svg viewBox="0 0 24 24">${PI[k]}</svg></span>`;
  const paletteGroupsHtml = () => {
    const groups = [
      [
        '输入组件',
        [
          ['input', '单行文本'],
          ['textarea', '多行文本'],
          ['number', '数字输入'],
          ['date', '日期选择'],
        ],
      ],
      [
        '选择组件',
        [
          ['select', '下拉选择'],
          ['user', '用户选择'],
          ['dept', '部门选择'],
        ],
      ],
      [
        '业务组件',
        [
          ['upload', '附件上传'],
          ['subform', '子表单'],
        ],
      ],
      [
        '布局与展示',
        [
          ['card', '分组卡片'],
          ['cols', '分栏布局'],
          ['label', '说明文字'],
        ],
      ],
    ];
    return groups
      .map(
        ([title, items]) =>
          `<div class="palette-group-title">${title}</div><div class="palette-grid" style="margin-top:6px">${items
            .map(([k, name]) => `<div class="palette-cell">${svg(k)}<span>${name}</span></div>`)
            .join('')}</div>`,
      )
      .join('');
  };

  function formDesigner(S, V) {
    const inner = `
      <div class="fd-shell">
        <div class="fd-toolbar">
          <div class="row"><span class="strong">表单名称：</span><span class="fc-input" style="width:180px">请假申请</span><span class="subline">表名：lc_form_leave</span></div>
          <div class="row">
            <button class="btn">返回列表</button>
            <button class="btn primary">保存</button>
            <button class="btn plain-primary" data-act="toast" data-msg="打开原生预览弹窗：label 与字段对比度同样受主题令牌保护">预览</button>
          </div>
        </div>
        <div class="fd-main">
          <aside class="fd-left">
            <div class="seg" style="width:100%"><button class="active" style="flex:1">组件</button><button style="flex:1">结构树</button></div>
            ${paletteGroupsHtml()}
          </aside>
          <main class="fd-canvas">
            <div class="spread" style="margin-bottom:12px"><span class="subline">页面 1</span><span class="subline">组件数 4</span></div>
            <div class="fd-canvas-paper">
              <div style="font-size:17px;font-weight:700;margin-bottom:4px">请假申请表</div>
              <div class="subline" style="margin-bottom:20px">带 * 为必填项，请如实填写休假信息</div>
              <div class="canvas-field"><div class="cf-label"><span class="danger-text">*</span> 请假类型</div><div class="canvas-input"><span>请选择请假类型</span><span>⌄</span></div></div>
              <div class="canvas-field"><div class="cf-label"><span class="danger-text">*</span> 开始时间</div><div class="canvas-input"><span>请选择日期时间</span><span>▣</span></div></div>
              <div class="canvas-field"><div class="cf-label">请假事由</div><div class="canvas-input" style="height:64px;align-items:flex-start;padding-top:8px">请输入请假事由</div></div>
              <div class="canvas-field"><div class="cf-label">附件材料</div><button class="btn plain-primary">上传附件</button></div>
            </div>
          </main>
          <aside class="_fc-r">
            <div class="fc-tabs"><div class="fc-tab active">组件配置</div><div class="fc-tab" data-act="toast" data-msg="切换到表单配置：下方 label 颜色同样保持 --lc-text-2（对比度 11.02:1）">表单配置</div></div>
            <div class="fc-form">
              <div class="el-form-item"><label class="el-form-item__label">标题（label）</label><div class="fc-input">请假类型</div></div>
              <div class="el-form-item"><label class="el-form-item__label">字段名称（field）</label><div class="fc-input mono">leave_type</div></div>
              <div class="el-form-item"><label class="el-form-item__label">占位提示（placeholder）</label><div class="fc-input">请选择请假类型</div></div>
              <div class="el-form-item"><label class="el-form-item__label">标签宽度 / 对齐方式</label><div class="fc-input"><span>100px</span><span class="muted">左对齐</span></div></div>
              <div class="fc-cfg-card" style="margin-top:14px">
                <div class="spread"><span class="strong text-2">组件事件配置</span><button class="btn plain-primary sm" data-act="open-event">设置事件</button></div>
                <div class="subline" style="margin-top:4px">配置组件事件触发时执行的脚本</div>
              </div>
              <div class="el-form-item" style="margin-top:14px"><label class="el-form-item__label">校验规则</label><div class="fc-input"><span>必填</span><span class="text-signal">已启用</span></div></div>
              <div class="el-form-item"><label class="el-form-item__label">选项数据（options）</label><div class="fc-cfg-card mono" style="margin-bottom:0">事假 / 病假 / 年假 / 调休</div></div>
            </div>
          </aside>
        </div>
      </div>`;
    return V.shellWindow('表单设计', '表', inner, S.prompt);
  }

  function eventModal() {
    return `<div class="overlay">
      <div class="modal event-modal">
        <div class="event-head-bar"><div class="row"><span>设置事件</span></div><button class="modal-close" data-act="close-modal">✕</button></div>
        <div class="event-body">
          <aside class="event-menu">
            <div class="subline" style="padding:0 6px 8px;font-weight:600">事件列表</div>
            <div class="event-menu-item active"><span>change · 值改变</span><span class="badge amber">已配置</span></div>
            <div class="event-menu-item"><span>click · 点击</span></div>
            <div class="event-menu-item"><span>blur · 失去焦点</span></div>
            <div class="event-menu-item"><span>focus · 获得焦点</span></div>
            <div style="margin-top:14px"><button class="btn plain-primary sm" style="width:100%" data-act="toast" data-msg="新增一个函数事件并自动生成默认模板">＋ 添加事件函数</button></div>
          </aside>
          <div class="event-editor">
            <div class="fn-sig"><span class="text-signal strong">function onChange</span><span>($inject)</span><span class="muted" style="margin-left:12px;font-size:12px">// 参数 $inject 注入 { api, ctx, self, args }</span></div>
            <div class="code-area"><span style="color:var(--lc-code-kw)">async function</span> <span style="color:var(--lc-code-fn)">onChange</span>({ api, ctx, self, args }) {
  <span style="color:var(--lc-text-muted)">// 级联清空下游字段，并远程拉取关联候选人</span>
  ctx.<span style="color:var(--lc-code-fn)">setValue</span>(<span style="color:var(--lc-code-str)">'approver'</span>, []);
  <span style="color:var(--lc-code-kw)">if</span> (!args || args.length === <span style="color:var(--lc-code-num)">0</span>) <span style="color:var(--lc-code-kw)">return</span>;

  <span style="color:var(--lc-code-kw)">const</span> res = <span style="color:var(--lc-code-kw)">await</span> api.<span style="color:var(--lc-code-fn)">get</span>(<span style="color:var(--lc-code-str)">'/users/search'</span>, {
    params: { keyword: <span style="color:var(--lc-code-str)">''</span>, page: <span style="color:var(--lc-code-num)">1</span>, pageSize: <span style="color:var(--lc-code-num)">20</span> }
  });
  self.<span style="color:var(--lc-code-fn)">emit</span>(<span style="color:var(--lc-code-str)">'change'</span>, res.list);
}</div>
            <div class="fn-tip">脚本在用户浏览器中执行 · 参数 $inject 包含 { api, ctx, self, args } · 保存时进行语法校验</div>
          </div>
        </div>
        <div class="modal-foot"><span class="muted" style="font-size:12px">支持 async 异步函数，可通过 api 调用后端接口</span><div class="row"><button class="btn" data-act="close-modal">取消</button><button class="btn primary" data-act="close-modal" data-toast-after="事件已保存（语法校验通过）">保存事件</button></div></div>
      </div>
    </div>`;
  }

  return { themeBoard, formDesigner, eventModal };
})();
