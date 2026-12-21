#!/usr/bin/env node
/**
 * CSS 令牌存在性 / 成对性检查（机械检查，补 CODING_STANDARDS「颜色只用 --lc-* 语义令牌、深浅两套」的文字约定）：
 * 1) web/src 中 var(--lc-*) 与静态 cssToken('--lc-*') 引用的令牌，必须在 web/src 内某处声明
 *    （CSS 声明 `--lc-x:` 或内联样式对象键 `'--lc-x':`）；
 * 2) web/src/styles/desktop.css 的 html.dark 与 html:not(.dark) 两块中声明的 --lc-* / --desktop-*
 *    令牌集合必须完全一致（新增令牌须同时提供深浅两套值）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webSrcDir = path.join(repoRoot, 'web', 'src');
const desktopCssPath = path.join(webSrcDir, 'styles', 'desktop.css');
const SOURCE_EXT = /\.(vue|css|ts)$/;

const DECL_RE = /(--lc-[A-Za-z0-9-]+)\s*:/g;
const INLINE_KEY_RE = /['"](--lc-[A-Za-z0-9-]+)['"]\s*:/g;
const VAR_REF_RE = /var\(\s*(--lc-[A-Za-z0-9-]+)/g;
const CSS_TOKEN_REF_RE = /cssToken\(\s*['"](--lc-[A-Za-z0-9-]+)['"]\s*\)/g;
const THEME_TOKEN_RE = /(--(?:lc|desktop)-[A-Za-z0-9-]+)\s*:/g;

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

for (const ref of references) {
  if (!definitions.has(ref.token)) {
    errors.push(`${relative(ref.file)}:${ref.line} 引用了未定义的令牌 ${ref.token}`);
  }
}

const parity = checkDesktopThemeParity(errors);

if (errors.length > 0) {
  console.error(`CSS 令牌检查失败（${errors.length} 项）：`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(
  `CSS 令牌检查通过：${files.length} 个源文件、${references.length} 处 --lc-* 引用均有定义；` +
    `desktop.css 深浅令牌各 ${parity.dark} 个且一致。`,
);
