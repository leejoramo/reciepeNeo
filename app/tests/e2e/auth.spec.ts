import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const AUTH_BASE_URL = process.env.E2E_AUTH_BASE_URL || 'http://127.0.0.1:5098'

test.describe('Authentication & Admin RBAC E2E (AUTH_ENABLED=true)', () => {
  test('redirects anonymous users to /login, signs in, manages users/groups/grants in /admin/users, and signs out', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Auth mutation flow verified on desktop viewport')

    // 1. Anonymous visit to protected page redirects to /login?next=...
    await page.goto(`${AUTH_BASE_URL}/recipes`)
    await expect(page).toHaveURL(/\/login\?next=%2Frecipes/)
    await expect(page.getByRole('heading', { name: /Sign In to recipeNeo/i })).toBeVisible()

    // 2. Bad password shows accessible alert
    await page.locator('#login-identifier').fill('e2e-admin')
    await page.locator('#login-password').fill('WrongPassword!')
    await page.getByRole('button', { name: 'Sign In' }).click()
    await expect(page.locator('.alert-error')).toContainText('Invalid username/email or password.')

    // 3. Valid login redirects back to /recipes with flash banner and account menu
    await page.locator('#login-identifier').fill('e2e-admin')
    await page.locator('#login-password').fill('AdminPassword123!')
    await page.getByRole('button', { name: 'Sign In' }).click()
    await expect(page).toHaveURL(new RegExp(`^${AUTH_BASE_URL}/recipes$`))
    await expect(page.locator('.flash-banner')).toContainText('Signed in as E2E Admin.')
    const accountMenuTrigger = page.locator('summary.nav-profile-trigger')
    await expect(accountMenuTrigger).toBeVisible()
    await expect(accountMenuTrigger).toHaveAttribute('aria-label', 'Account menu (E2E Admin)')

    // 4. Navigate to /admin/users and verify WCAG 2.1 AA
    await page.goto(`${AUTH_BASE_URL}/admin/users`)
    await expect(page.getByRole('heading', { name: /Users, Groups, Scoped Roles & API Tokens/i })).toBeVisible()
    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(axe.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious')).toEqual([])

    // 5. Create a user, create a group, grant scoped role, and revoke it
    await page.locator('#new-username').fill('chef-e2e')
    await page.locator('#new-email').fill('chef-e2e@example.com')
    await page.locator('#new-display-name').fill('Chef E2E')
    await page.locator('#new-password').fill('ChefPassword123!')
    await page.getByRole('button', { name: 'Create User' }).click()
    await expect(page.locator('.flash-banner')).toContainText('Created local break-glass user "chef-e2e".')

    await page.locator('#new-group-name').fill('KitchenE2E')
    await page.locator('#new-group-desc').fill('Kitchen team')
    await page.getByRole('button', { name: 'Create Group' }).click()
    await expect(page.locator('.flash-banner')).toContainText('Created group "KitchenE2E".')

    await page.locator('#grant-principal-type').selectOption('user')
    await page.locator('#grant-principal-id').selectOption({ label: 'User: chef-e2e' })
    await page.locator('#grant-role').selectOption('Reader')
    await page.locator('#grant-scope').fill('/recipes')
    await page.getByRole('button', { name: 'Grant Role' }).click()
    await expect(page.locator('.flash-banner')).toContainText('Granted "Reader" on "/recipes".')
    await expect(page.locator('#grants-table')).toContainText('chef-e2e')

    // Revoke the chef-e2e grant
    const chefRow = page.locator('#grants-table tbody tr', { hasText: 'chef-e2e' })
    await chefRow.getByRole('button', { name: 'Revoke' }).click()
    await expect(page.locator('.flash-banner')).toContainText('Revoked role grant.')

    // 6. Sign out via account menu and confirm protected route bounces back to /login
    await page.locator('summary.nav-profile-trigger').click()
    await page.getByRole('menuitem', { name: 'Logout' }).click()
    await expect(page).toHaveURL(/\/login$/)

    await page.goto(`${AUTH_BASE_URL}/admin/users`)
    await expect(page).toHaveURL(/\/login\?next=%2Fadmin%2Fusers/)
  })
})
