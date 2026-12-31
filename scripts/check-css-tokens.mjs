#!/usr/bin/env node
/**
 * CSS 令牌存在性 / 成对性 / 防新增裸色棘轮检查（机械检查，补 CODING_STANDARDS「颜色只用 --lc-* 语义令牌、深浅两套」的文字约定）：
 * 1) web/src 中 var(--lc-*) 与静态 cssToken('--lc-*') 引用的令牌，必须在 web/src 内某处声明
 *    （CSS 声明 `--lc-x:` 或内联样式对象键 `'--lc-x':`）；
 * 2) web/src/styles/desktop.css 的 html.dark 与 html:not(.dark) 两块中声明的 --lc-* / --desktop-*
 *    令牌集合必须完全一致（新增令牌须同时提供深浅两套值）；
 * 3) 裸色棘轮（ADR-0016）：仅纯令牌定义文件 desktop.css 豁免；console.css 与其余 .vue/.css/.ts
 *    一并统计 hex 与 rgb()/rgba() 裸色数（含 `--foo: rgba(...)` 自定义属性值，防止绕过），
 *    逐文件不得超过 scripts/css-color-baseline.json 记录值，未列入基线的新文件裸色数必须为 0。
 *    基线只降不升：`--update-baseline` 在清理后收紧快照，若任一文件计数高于原基线则拒绝写文件并非 0 退出。
 *
 * CLI 参数：
 *   --update-baseline   仅在不超原基线时收紧写入基线（0 裸色文件不写入条目）
 *   --root <dir>        指定扫描根（默认 <repo>/web/src）
 *   --baseline <file>   指定基线 JSON 文件（默认 scripts/css-color-baseline.json）
 *   --skip-theme-check  跳过 --lc-* 定义与 desktop.css 深浅成对检查（仅供最小裸色 fixture 黑盒测试使用）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function optionValue(flag) {
  const index = process.argv.indexOf(flag);
  return index === -1 ? undefined : process.argv[index + 1];
}

const rootOption = optionValue('--root');
const baselineOption = optionValue('--baseline');
const updateBaseline = process.argv.includes('--update-baseline');
const skipThemeCheck = process.argv.includes('--skip-theme-check');

const webSrcDir = rootOption ? path.resolve(rootOption) : path.join(repoRoot, 'web', 'src');
const desktopCssPath = path.join(webSrcDir, 'styles', 'desktop.css');
const colorBaselinePath = baselineOption
  ? path.resolve(baselineOption)
  : path.join(repoRoot, 'scripts', 'css-color-baseline.json');
const COLOR_EXEMPT_FILES = new Set(['web/src/styles/desktop.css']);
const SOURCE_EXT = /\.(vue|css|ts)$/;

const DECL_RE = /(--lc-[A-Za-z0-9-]+)\s*:/g;
const INLINE_KEY_RE = /['"](--lc-[A-Za-z0-9-]+)['"]\s*:/g;
const VAR_REF_RE = /var\(\s*(--lc-[A-Za-z0-9-]+)/g;
const CSS_TOKEN_REF_RE = /cssToken\(\s*['"](--lc-[A-Za-z0-9-]+)['"]\s*\)/g;
const THEME_TOKEN_RE = /(--(?:lc|desktop)-[A-Za-z0-9-]+)\s*:/g;
const HEX_COLOR_RE = /(?<![\w#])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-fA-F])/g;
const RGB_LITERAL_RE = /rgba?\(\s*[\d.][^)]*\)/gi;

function stripComments(text) {
  const blankKeepLines = (match) => match.replace(/[^\n]/g, ' ');
  return text.replace(/\/\*[\s\S]*?\*\//g, blankKeepLines).replace(/<!--[\s\S]*?-->/g, blankKeepLines);
}

function listSourceFiles(dir) {
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...listSourceFiles(fullPath));
    } else if (entry.isFile() && SOURCE_EXT.test(entry.name)) {
      result.push(fullPath);
    }
  }
  return result;
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

function relative(file) {
  return path.relative(repoRoot, file).split(path.sep).join('/');
}

/** 扫描文件在基线中的键（固定为 web/src/<相对路径>，自定义 --root 时键格式保持一致） */
function relKey(file) {
  return `web/src/${path.relative(webSrcDir, file).split(path.sep).join('/')}`;
}

function collectMatches(regex, text) {
  regex.lastIndex = 0;
  const found = [];
  let match;
  while ((match = regex.exec(text)) !== null) {
    found.push({ token: match[1], line: lineOf(text, match.index) });
  }
  return found;
}

function topLevelBlocks(css) {
  const blocks = [];
  let cursor = 0;
  while (cursor < css.length) {
    const open = css.indexOf('{', cursor);
    if (open === -1) break;
    const selector = css.slice(cursor, open).trim();
    let depth = 1;
    let i = open + 1;
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      i += 1;
    }
    const body = css.slice(open + 1, i - 1);
    if (!body.includes('{')) blocks.push({ selector, body });
    cursor = i;
  }
  return blocks;
}

function checkDesktopThemeParity(errors) {
  if (!fs.existsSync(desktopCssPath)) {
    errors.push(`缺少 ${relative(desktopCssPath)}`);
    return null;
  }
  const blocks = topLevelBlocks(stripComments(fs.readFileSync(desktopCssPath, 'utf8')));
  const dark = blocks.find((block) => block.selector === 'html.dark');
  const light = blocks.find((block) => block.selector === 'html:not(.dark)');
  if (!dark || !light) {
    errors.push('desktop.css 缺少 html.dark 或 html:not(.dark) 令牌块');
    return null;
  }
  const tokensOf = (body) => [...new Set([...body.matchAll(THEME_TOKEN_RE)].map((match) => match[1]))];
  const darkTokens = new Set(tokensOf(dark.body));
  const lightTokens = new Set(tokensOf(light.body));
  for (const token of darkTokens) {
    if (!lightTokens.has(token)) {
      errors.push(`desktop.css: ${token} 仅在 html.dark 中声明，浅色主题 html:not(.dark) 缺少同名令牌`);
    }
  }
  for (const token of lightTokens) {
    if (!darkTokens.has(token)) {
      errors.push(`desktop.css: ${token} 仅在 html:not(.dark) 中声明，深色主题 html.dark 缺少同名令牌`);
    }
  }
  return { dark: darkTokens.size, light: lightTokens.size };
}

const errors = [];
const files = listSourceFiles(webSrcDir);
const definitions = new Set();
const references = [];

for (const file of files) {
  const text = stripComments(fs.readFileSync(file, 'utf8'));
  for (const def of collectMatches(DECL_RE, text)) definitions.add(def.token);
  for (const def of collectMatches(INLINE_KEY_RE, text)) definitions.add(def.token);
  for (const ref of collectMatches(VAR_REF_RE, text)) references.push({ ...ref, file });
  for (const ref of collectMatches(CSS_TOKEN_REF_RE, text)) references.push({ ...ref, file });
}

if (!skipThemeCheck) {
  for (const ref of references) {
    if (!definitions.has(ref.token)) {
      errors.push(`${relKey(ref.file)}:${ref.line} 引用了未定义的令牌 ${ref.token}`);
    }
  }
}

const parity = skipThemeCheck ? null : checkDesktopThemeParity(errors);

function countBareColors(text, relPath) {
  if (COLOR_EXEMPT_FILES.has(relPath)) return 0;
  const clean = stripComments(text);
  const hexCount = (clean.match(HEX_COLOR_RE) ?? []).length;
  // rgb()/rgba() 字面量全部计入（包括 --foo: rgba(...) 自定义属性声明中的值）
  const rgbCount = (clean.match(RGB_LITERAL_RE) ?? []).length;
  return hexCount + rgbCount;
}

const bareColors = {};
for (const file of files) {
  const rel = relKey(file);
  const count = countBareColors(fs.readFileSync(file, 'utf8'), rel);
  if (count > 0) bareColors[rel] = count;
}

const sortedBareColors = Object.fromEntries(
  Object.keys(bareColors)
    .sort()
    .map((key) => [key, bareColors[key]]),
);

const oldBaseline = fs.existsSync(colorBaselinePath) ? JSON.parse(fs.readFileSync(colorBaselinePath, 'utf8')) : {};

if (updateBaseline) {
  for (const [rel, count] of Object.entries(sortedBareColors)) {
    const allowed = oldBaseline[rel] ?? 0;
    if (count > allowed) {
      errors.push(`${rel}: 新裸色数 ${count} 高于原基线 ${allowed}（基线只降不升，拒绝 --update-baseline 写入）`);
    }
  }
} else {
  if (!fs.existsSync(colorBaselinePath)) {
    errors.push(
      `缺少裸色基线文件 ${relative(colorBaselinePath)}，请先运行 node scripts/check-css-tokens.mjs --update-baseline`,
    );
  } else {
    for (const [rel, count] of Object.entries(sortedBareColors)) {
      const allowed = oldBaseline[rel] ?? 0;
      if (count > allowed) {
        errors.push(
          `${rel}: 裸色值 ${count} 处超过基线 ${allowed} 处（业务文件请使用 --lc-* 令牌；未列入基线的文件必须为 0）`,
        );
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`CSS 令牌检查失败（${errors.length} 项）：`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

if (updateBaseline) {
  fs.mkdirSync(path.dirname(colorBaselinePath), { recursive: true });
  fs.writeFileSync(colorBaselinePath, `${JSON.stringify(sortedBareColors, null, 2)}\n`, 'utf8');
}

const baselineNote = updateBaseline ? '基线已收紧写入' : '裸色棘轮未超基线';
const themeNote = parity
  ? `desktop.css 深浅令牌各 ${parity.dark} 个且一致`
  : '已按 --skip-theme-check 跳过主题令牌检查';
console.log(
  `CSS 令牌检查通过：${files.length} 个源文件、${references.length} 处 --lc-* 引用均有定义；${themeNote}；${baselineNote}。`,
);
