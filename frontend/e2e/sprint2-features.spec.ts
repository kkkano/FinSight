import { expect, test } from '@playwright/test';

import { E2E_SESSION_ID, installAuthenticatedSession } from './helpers/auth';

test.beforeEach(async ({ page }) => {
  await page.addInitScript((sessionId) => {
    localStorage.clear();
    sessionStorage.setItem('finsight-welcome-gate-passed', '1');
    localStorage.setItem('finsight-session-id', sessionId);
  }, E2E_SESSION_ID);
  await installAuthenticatedSession(page);
});

test.describe('移动导航', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('可展开、收起并进入 Dashboard', async ({ page }) => {
    await page.goto('/chat');
    const sidebar = page.getByTestId('sidebar');
    const mobileToggle = page.getByTestId('mobile-sidebar-toggle');
    await expect(sidebar).toBeHidden();
    await expect(mobileToggle).toBeVisible();

    await mobileToggle.click();
    await expect(sidebar).toBeVisible();
    await page.getByTestId('sidebar-nav-dashboard').click();

    await expect(page).toHaveURL('/dashboard');
    await expect(page.getByLabel('搜索行情')).toBeVisible();
    await expect(sidebar).toBeHidden();
    await expect(page.getByTestId('mobile-sidebar-toggle')).toBeVisible();
  });
});

test.describe('命令面板', () => {
  test('Ctrl+K 打开，Escape 关闭', async ({ page }) => {
    await page.goto('/chat');
    await page.keyboard.press('Control+k');

    const dialog = page.locator('div[role="dialog"][aria-label="命令面板"]');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('input[aria-label="搜索标的或命令"]')).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  test('搜索结果支持键盘选择', async ({ page }) => {
    await page.goto('/dashboard/AAPL');
    const initialTheme = await page.evaluate(() => document.documentElement.classList.contains('dark'));
    await page.keyboard.press('Control+k');

    const dialog = page.locator('div[role="dialog"][aria-label="命令面板"]');
    const input = dialog.locator('input[aria-label="搜索标的或命令"]');
    await input.fill('明暗主题');

    const options = dialog.locator('button[role="option"]');
    await expect(options.first()).toBeVisible();
    await expect(options.first()).toContainText('切换明暗主题');
    await input.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
      .toBe(!initialTheme);
  });
});
