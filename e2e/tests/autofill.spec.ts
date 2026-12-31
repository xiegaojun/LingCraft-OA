import { expect, test, type Locator } from '@playwright/test';
import { loginAsAdmin, windowFor } from '../helpers';

/** 读取 data-testid 定位控件的 inner input 的 autocomplete 属性（兼容 testid 落在 input 本身或外层容器） */
async function autocompleteOf(trigger: Locator): Promise<string | null> {
  return trigger.evaluate((el) => {
    const input = el instanceof HTMLInputElement ? el : el.querySelector('input');
    return input?.getAttribute('autocomplete') ?? null;
  });
}

/** 读取元素上解析后的自动填充覆盖令牌（背景 / 文字） */
async function autofillTokens(locator: Locator): Promise<{ bg: string; text: string }> {
  return locator.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      bg: style.getPropertyValue('--lc-autofill-bg').trim(),
      text: style.getPropertyValue('--lc-autofill-text').trim(),
    };
  });
}

function normalizeHex(value: string): string {
  const short = /^#([0-9a-f]{3})$/i.exec(value);
  if (!short) {
    return value.toLowerCase();
  }
  return `#${short[1]
    .split('')
    .map((ch) => ch + ch)
    .join('')}`.toLowerCase();
}

function matchesColor(actual: string, hex: string, rgb: string): boolean {
  return normalizeHex(actual) === hex || new RegExp(rgb.replace(/\s+/g, '\\s*'), 'i').test(actual);
}

test.describe('浏览器自动填充策略与样式（Seam B 冒烟）', () => {
  test('登录/个人中心/用户管理密码输入框统一 autocomplete 且共享 autofill 背景覆盖适配深浅主题', async ({ page }) => {
    // ---------- 1. 登录页（浅色面板）：账号 off、密码 new-password ----------
    await page.goto('/login');
    await expect(page.getByTestId('login-username')).toBeVisible();
    expect(await autocompleteOf(page.getByTestId('login-username'))).toBe('off');
    expect(await autocompleteOf(page.getByTestId('login-password'))).toBe('new-password');

    // 共享 autofill 覆盖规则（不限 .login-panel，使用主题令牌）
    const autofillRules = await page.evaluate(() => {
      const found: string[] = [];
      for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList;
        try {
          rules = sheet.cssRules;
        } catch {
          continue;
        }
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSStyleRule && rule.selectorText.includes('input:-webkit-autofill')) {
            found.push(`${rule.selectorText} { ${rule.style.cssText} }`);
          }
        }
      }
      return found;
    });
    expect(autofillRules.length).toBeGreaterThan(0);
    expect(autofillRules.some((text) => !text.includes('.login-panel') && text.includes('--lc-autofill-bg'))).toBe(
      true,
    );

    // 浅色主题令牌（登录面板：白底深字）
    const lightTokens = await autofillTokens(page.getByTestId('login-password'));
    expect(matchesColor(lightTokens.bg, '#ffffff', 'rgb(255, 255, 255)')).toBe(true);
    expect(matchesColor(lightTokens.text, '#10141b', 'rgb(16, 20, 27)')).toBe(true);

    // ---------- 2. 控制台深色主题（个人中心）：原密码/新密码 new-password，令牌为深色输入底色/文字 ----------
    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-profile').dblclick();
    const profileWin = windowFor(page, 'profile');
    await expect(profileWin.getByTestId('profile-page')).toBeVisible();

    expect(await autocompleteOf(profileWin.getByTestId('profile-password-old'))).toBe('new-password');
    expect(await autocompleteOf(profileWin.getByTestId('profile-password-new'))).toBe('new-password');
    expect(await autocompleteOf(profileWin.getByTestId('profile-form-name'))).toBe('off');
    expect(await autocompleteOf(profileWin.getByTestId('profile-form-phone'))).toBe('off');
    expect(await autocompleteOf(profileWin.getByTestId('profile-form-email'))).toBe('off');

    const darkTokens = await autofillTokens(profileWin.getByTestId('profile-password-new'));
    expect(matchesColor(darkTokens.bg, '#1b212b', 'rgb(27, 33, 43)')).toBe(true);
    expect(matchesColor(darkTokens.text, '#e6ebf2', 'rgb(230, 235, 242)')).toBe(true);

    await profileWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 3. 用户管理：新增密码与重置密码输入框 new-password ----------
    await page.getByTestId('desktop-icon-user-manage').dblclick();
    const userWin = windowFor(page, 'user-manage');
    await expect(userWin.getByTestId('user-manage-page')).toBeVisible();

    await userWin.getByTestId('user-create-btn').click();
    await expect(page.getByTestId('user-form')).toBeVisible();
    expect(await autocompleteOf(page.getByTestId('user-form-username'))).toBe('off');
    expect(await autocompleteOf(page.getByTestId('user-form-name'))).toBe('off');
    expect(await autocompleteOf(page.getByTestId('user-form-password'))).toBe('new-password');
    await page.getByTestId('user-form-cancel').click();
    await expect(page.getByTestId('user-form')).toBeHidden();

    const adminRow = userWin.getByTestId('user-table').locator('.el-table__body tbody tr').filter({ hasText: 'admin' });
    await adminRow.getByTestId('user-reset-pwd-btn').click();
    await expect(page.getByTestId('reset-pwd-form')).toBeVisible();
    expect(await autocompleteOf(page.getByTestId('reset-pwd-input'))).toBe('new-password');
    await page.getByTestId('reset-pwd-cancel').click();
    await expect(page.getByTestId('reset-pwd-form')).toBeHidden();
  });
});
