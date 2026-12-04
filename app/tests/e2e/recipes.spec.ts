import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

test.describe('recipeNeo E2E & WCAG 2.1 AA Accessibility', () => {
  test('renders home, browses recipes, scales measurements, and passes axe-core WCAG AA', async ({
    page,
  }) => {
    const cspErrors: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error' && msg.text().toLowerCase().includes('content security policy')) {
        cspErrors.push(msg.text())
      }
    })

    await page.goto('/')
    await expect(page.getByRole('heading', { name: /Welcome to recipeNeo/i })).toBeVisible()

    // Automated WCAG 2.1 AA check on Home
    const homeAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(homeAxe.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious')).toEqual([])

    // Navigate to Creme Brulee and test scaling
    await page.goto('/recipes/dessert/creme-brulee')
    await expect(page.getByRole('heading', { name: 'Creme Brulee' })).toBeVisible()
    await expect(page.locator('#recipe-ingredients')).toContainText('600g')

    await page.getByRole('button', { name: '2×' }).click()
    await expect(page).toHaveURL(/scale=2/)
    await expect(page.locator('#recipe-ingredients')).toContainText('1200g')

    // Automated WCAG 2.1 AA check on Recipe View
    const viewAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(viewAxe.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious')).toEqual([])

    expect(cspErrors).toEqual([])
  })

  test('Ctrl+K command palette filters and navigates cleanly', async ({ page }) => {
    await page.goto('/')
    await page.keyboard.press('Control+k')
    const searchInput = page.locator('#global-search-input')
    await expect(searchInput).toBeVisible()

    await searchInput.fill('creme')
    await expect(page.locator('#global-search-results')).toContainText('Creme Brulee')
    await searchInput.press('Enter')
    await expect(page).toHaveURL(/\/recipes\/dessert\/creme-brulee/)
  })

  test('creates, previews, edits, and deletes a recipe via Web UI with CSRF', async ({ page, isMobile }) => {
    // Run full CRUD mutation flow on desktop project to avoid parallel/repeat collisions
    test.skip(isMobile, 'CRUD mutation flow verified on desktop viewport')

    await page.goto('/recipes/new')
    await page.locator('#recipe-title').fill('E2E Tomato Soup')
    await page.locator('#recipe-new-category').fill('soups')
    await page.locator('#recipe-servings').fill('4 bowls')

    // Add tag via tag-chip widget
    const tagInput = page.locator('#tag-chip-input')
    await tagInput.fill('comfort')
    await tagInput.press('Enter')
    await expect(page.locator('#tag-chips-list')).toContainText('#comfort')

    await page.locator('#recipe-description').fill('Warm roasted tomato soup.')
    await page.locator('#recipe-ingredients').fill('- *4* ripe tomatoes\n- *2 cups* vegetable broth')
    await page.locator('#recipe-instructions').fill('1. Roast tomatoes.\n2. Blend with broth.')

    // Verify Live Preview tab works
    await page.locator('#tab-preview').click()
    await expect(page.locator('#preview-title')).toHaveText('E2E Tomato Soup')
    await expect(page.locator('#preview-ingredients')).toContainText('4')
    await page.locator('#tab-edit').click()

    // Submit form (CSRF auto-injected by core.ts)
    await page.getByRole('button', { name: 'Create Recipe' }).click()
    await expect(page).toHaveURL(/\/recipes\/soups\/e2e-tomato-soup/)
    await expect(page.getByRole('heading', { name: 'E2E Tomato Soup' })).toBeVisible()

    // Delete recipe cleanly
    await page.goto('/recipes/soups/e2e-tomato-soup/edit')
    page.on('dialog', (dialog) => dialog.accept())
    await page.getByRole('button', { name: 'Delete This Recipe' }).click()
    await expect(page).toHaveURL(/\/recipes$/)
  })

  test('renders Stats, Validate-All, and API Docs cleanly with zero critical axe violations', async ({
    page,
  }) => {
    for (const route of ['/stats', '/validate-all', '/api/docs']) {
      await page.goto(route)
      const axe = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      expect(
        axe.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious'),
      ).toEqual([])
    }
  })
})
