import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, test } from '@playwright/test'

// Valid 1x1 PNG buffer for Playwright file-upload E2E tests
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/**
 * Runs unconditional strict axe-core WCAG 2.1 AA analysis (including 4.5:1 color-contrast)
 * and returns critical/serious violations.
 */
async function getAxeViolations(page: Page) {
  const res = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  return res.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious')
}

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
    await expect(page.getByRole('heading', { name: /Updates|Content Sections/i }).first()).toBeVisible()

    // Automated WCAG 2.1 AA check on Home (Neo2 default)
    expect(await getAxeViolations(page)).toEqual([])

    // Navigate to Creme Brulee and test collapsible scaling bar
    await page.goto('/recipes/dessert/creme-brulee')
    await expect(page.getByRole('heading', { name: 'Creme Brulee' })).toBeVisible()
    await expect(page.locator('#recipe-ingredients')).toContainText('600g')

    // Starts collapsed showing Scale & Yields summary
    const scalingToggle = page.locator('[data-scaling-toggle="true"]')
    await expect(scalingToggle).toHaveAttribute('aria-expanded', 'false')
    await expect(scalingToggle).toContainText('Scale: 1×')
    await expect(scalingToggle).toContainText('Yields: 6 portions')

    // Expand scaling panel and test preset, portions sync, steppers, and Reset
    await scalingToggle.click()
    await expect(scalingToggle).toHaveAttribute('aria-expanded', 'true')

    await page.getByRole('link', { name: '2×' }).click()
    await expect(page).toHaveURL(/scale=2/)
    await expect(page.locator('#recipe-ingredients')).toContainText('1200g')
    await expect(page.getByRole('link', { name: 'Reset' })).toBeVisible()

    // Bidirectional Portions -> Scale sync (6 base portions -> 18 portions = 3x)
    const portionsInput = page.locator('#target-portions-input')
    await expect(portionsInput).toHaveValue('12')
    await portionsInput.fill('18')
    await portionsInput.press('Tab')
    await expect(page).toHaveURL(/scale=3/)
    await expect(page.locator('#recipe-ingredients')).toContainText('1800g')

    // Reusable numberStepper (+) works on both Scale (+0.25) and Portions (+1)
    await page.getByRole('button', { name: 'Increase scale' }).click()
    await expect(page).toHaveURL(/scale=3\.25/)
    await page.getByRole('button', { name: 'Decrease scale' }).click()
    await expect(page).toHaveURL(/scale=3/)
    await page.getByRole('button', { name: /Increase portions/i }).click()
    await expect(page).toHaveURL(/scale=3\.17/)
    await page.getByRole('link', { name: 'Reset' }).click()
    await expect(page).toHaveURL(/scale=1/)

    // Automated WCAG 2.1 AA check on Recipe View
    expect(await getAxeViolations(page)).toEqual([])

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

  test('validates in-browser, runs Draft -> Publish -> Archive -> Restore workflow, and passes axe-core on editor', async ({
    page,
    isMobile,
  }) => {
    // Run full CRUD & workflow mutation flow on desktop project to avoid parallel/repeat collisions
    test.skip(isMobile, 'CRUD mutation flow verified on desktop viewport')

    const cspErrors: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error' && msg.text().toLowerCase().includes('content security policy')) {
        cspErrors.push(msg.text())
      }
    })

    await page.goto('/recipes/new')

    // Verify 3 independent Tiptap WYSIWYG instances mounted (description, ingredients, instructions)
    const descEditor = page.locator('[data-field-id="field_description"] .ProseMirror')
    const ingEditor = page.locator('[data-field-id="field_ingredients"] .ProseMirror')
    const instEditor = page.locator('[data-field-id="field_instructions"] .ProseMirror')
    await expect(descEditor).toBeVisible()
    await expect(ingEditor).toBeVisible()
    await expect(instEditor).toBeVisible()
    await expect(page.locator('#field_ingredients')).toBeHidden()
    await expect(page.locator('#field_instructions')).toBeHidden()

    // Verify consistent canonical toolbar button order across all three editors
    const getToolbarLabels = async (fieldId: string) =>
      page
        .locator(`[data-field-id="${fieldId}"] .tiptap-toolbar button.tiptap-btn`)
        .evaluateAll((btns) => btns.map((b) => b.getAttribute('aria-label')))

    expect(await getToolbarLabels('field_description')).toEqual([
      'Bold',
      'Italic',
      '• List',
      '1. List',
      'Undo',
      'Redo',
    ])
    expect(await getToolbarLabels('field_ingredients')).toEqual([
      'Group',
      'Bold',
      'Scalable Amount',
      '• List',
      'Undo',
      'Redo',
    ])
    expect(await getToolbarLabels('field_instructions')).toEqual([
      'H3',
      'Bold',
      'Italic',
      'Scalable Amount',
      '• List',
      '1. List',
      'Code',
      'Undo',
      'Redo',
    ])

    // Automated WCAG 2.1 AA check on Tiptap-enhanced schema-rendered editor
    expect(await getAxeViolations(page)).toEqual([])

    // Trigger client-side Zod validation by clicking Publish with empty ingredients/instructions
    await page.locator('#field_title').fill('E2E Tomato Soup')
    await page.locator('#field_category_new').fill('soups')
    await page.getByRole('button', { name: 'Publish' }).click()
    await expect(page).toHaveURL(/\/recipes\/new/)
    await expect(page.locator('#field_ingredients_error')).toBeVisible()

    // Save Draft succeeds without ingredients/instructions and shows flash banner
    await page.getByRole('button', { name: 'Save Draft' }).click()
    await expect(page).toHaveURL(/\/recipes\/soups\/e2e-tomato-soup/)
    await expect(page.locator('[data-workflow-state="Draft"]')).toBeVisible()
    await expect(page.locator('.flash-banner')).toContainText('Created "E2E Tomato Soup" (Draft).')

    // Edit draft using Tiptap WYSIWYG instances (including Scalable Amount button) and Publish
    await page.goto('/recipes/soups/e2e-tomato-soup/edit')
    await page.locator('#field_servings').fill('4 bowls')
    await page.locator('#field_prepTime').fill('1h 15m')

    const tagInput = page.locator('#tag-chip-input')
    await tagInput.fill('comfort')
    await tagInput.press('Enter')
    await expect(page.locator('#tag-chips-list')).toContainText('#comfort')

    await descEditor.click()
    await page.keyboard.type('Warm roasted tomato soup.')

    // Use ingredients toolbar: Bullet List + Scalable Amount (*4*) + text
    const ingShell = page.locator('[data-field-id="field_ingredients"]')
    await ingEditor.click()
    await ingShell.getByRole('button', { name: '• List' }).click()
    await ingShell.getByRole('button', { name: 'Scalable Amount' }).click()
    await page.keyboard.type('4')
    await ingShell.getByRole('button', { name: 'Scalable Amount' }).click()
    await page.keyboard.type(' ripe tomatoes')

    // Use instructions keyboard shortcut Mod+Shift+M (*1 cup*) + Italic button (_gently_)
    const instShell = page.locator('[data-field-id="field_instructions"]')
    await instEditor.click()
    await page.keyboard.type('Add ')
    await page.keyboard.press('Control+Shift+M')
    await page.keyboard.type('1 cup')
    await page.keyboard.press('Control+Shift+M')
    await page.keyboard.type(' broth and stir ')
    await instShell.getByRole('button', { name: 'Italic' }).click()
    await page.keyboard.type('gently')
    await instShell.getByRole('button', { name: 'Italic' }).click()
    await page.keyboard.type('.')

    await page.locator('#tab-preview').click()
    await expect(page.locator('#preview-title')).toHaveText('E2E Tomato Soup')
    await expect(page.locator('#preview-ingredients')).toContainText('4')
    await page.locator('#tab-edit').click()

    // Upload 2 photos, edit titles, reorder #2 -> #1 (Cover), and Publish
    const fileInput = page.locator('#field_images')
    await fileInput.setInputFiles([
      { name: 'prep-bowl.png', mimeType: 'image/png', buffer: TINY_PNG_BUFFER },
      { name: 'finished-soup.png', mimeType: 'image/png', buffer: TINY_PNG_BUFFER },
    ])
    const galleryCards = page.locator('.image-gallery-card')
    await expect(galleryCards).toHaveCount(2)
    await expect(galleryCards.nth(0).locator('.image-gallery-badge.is-cover')).toHaveText('Cover')

    await galleryCards.nth(0).locator('.image-gallery-title-input').fill('Fresh Tomatoes')
    await galleryCards.nth(1).locator('.image-gallery-title-input').fill('Steaming Bowl')
    // Click near upper-left of Steaming Bowl thumbnail to set a custom focal point
    await galleryCards.nth(1).locator('.image-gallery-thumb').click({ position: { x: 25, y: 20 } })
    await galleryCards.nth(1).getByRole('button', { name: /Move Steaming Bowl earlier/i }).click()
    await expect(galleryCards.nth(0).locator('.image-gallery-title-input')).toHaveValue('Steaming Bowl')

    await page.getByRole('button', { name: 'Publish' }).click()
    await expect(page).toHaveURL(/\/recipes\/soups\/e2e-tomato-soup/)
    await expect(page.locator('[data-workflow-state="Published"]')).toBeVisible()
    await expect(page.locator('.recipe-section-header .recipe-prep-time')).toContainText('01:15')
    await expect(page.locator('.recipe-section-header .recipe-prep-time svg')).toBeVisible()

    // Verify photo cards render in new order with captions, pass axe-core, and open lightbox
    const viewCards = page.locator('.photo-card')
    await expect(viewCards).toHaveCount(2)
    await expect(viewCards.nth(0).locator('figcaption')).toHaveText('Steaming Bowl')
    await expect(viewCards.nth(1).locator('figcaption')).toHaveText('Fresh Tomatoes')

    expect(await getAxeViolations(page)).toEqual([])

    await viewCards.nth(0).locator('img').click()
    await expect(page.locator('#image-lightbox-dialog')).toBeVisible()
    await expect(page.locator('#lightbox-caption')).toHaveText('Steaming Bowl')
    await page.locator('[data-action="close-lightbox"]').click()
    await expect(page.locator('#image-lightbox-dialog')).toBeHidden()

    // Verify raw Markdown has synchronized ## Images section with custom focal point
    const mdRes = await page.request.get('/recipes/soups/e2e-tomato-soup.md')
    expect(mdRes.status()).toBe(200)
    const mdText = await mdRes.text()
    expect(mdText).toMatch(
      /## Images\n\n1\. !\[Steaming Bowl\]\(finished-soup\.png "focal:\d+% \d+%"\)\n2\. !\[Fresh Tomatoes\]\(prep-bowl\.png/,
    )
    await expect(viewCards.nth(0).locator('img')).toHaveAttribute('style', /object-position:\s*\d+% \d+%/)

    // Verify *4* and *1 cup* serialized with asterisks so 2x scaling produces 8 ripe tomatoes and 2 cup broth,
    // while _gently_ stays italicized and unscaled!
    await page.locator('[data-scaling-toggle="true"]').click()
    await page.getByRole('link', { name: '2×' }).click()
    await expect(page.locator('#recipe-ingredients')).toContainText('8 ripe tomatoes')
    await expect(page.locator('#recipe-instructions')).toContainText('2 cup')
    await expect(page.locator('#recipe-instructions em', { hasText: 'gently' })).toBeVisible()

    // Return to edit, mark photo #2 for deletion, save, and verify only 1 photo remains
    await page.goto('/recipes/soups/e2e-tomato-soup/edit')
    await expect(galleryCards).toHaveCount(2)
    await galleryCards.nth(1).getByRole('button', { name: /Delete Fresh Tomatoes/i }).click()
    await expect(galleryCards.nth(1).locator('.image-gallery-badge.is-deleted')).toHaveText(
      'Will Delete',
    )
    await page.getByRole('button', { name: 'Save Changes' }).click()
    await expect(page).toHaveURL(/\/recipes\/soups\/e2e-tomato-soup/)
    await expect(page.locator('.photo-card')).toHaveCount(1)
    await expect(page.locator('.photo-card figcaption')).toHaveText('Steaming Bowl')

    // Archive -> verify Tiptap becomes read-only (contenteditable="false") -> Restore to Draft
    await page.goto('/recipes/soups/e2e-tomato-soup/edit')
    await page.getByRole('button', { name: 'Archive' }).click()
    await expect(page.locator('[data-workflow-state="Archived"]')).toBeVisible()

    await page.goto('/recipes/soups/e2e-tomato-soup/edit')
    await expect(page.locator('#field_title')).toHaveAttribute('readonly')
    await expect(page.locator('[data-field-id="field_ingredients"] .ProseMirror')).toHaveAttribute(
      'contenteditable',
      'false',
    )
    await page.getByRole('button', { name: 'Restore to Draft' }).click()
    await expect(page.locator('[data-workflow-state="Draft"]')).toBeVisible()

    // Delete recipe cleanly
    await page.goto('/recipes/soups/e2e-tomato-soup/edit')
    page.on('dialog', (dialog) => dialog.accept())
    await page.getByRole('button', { name: 'Delete This Recipe' }).click()
    await expect(page).toHaveURL(/\/recipes$/)

    expect(cspErrors).toEqual([])
  })

  test('renders Stats, Validate-All, API Docs, Login, and Admin Users cleanly with zero critical axe violations', async ({
    page,
  }) => {
    for (const route of ['/stats', '/validate-all', '/api/docs', '/login', '/admin/users']) {
      await page.goto(route)
      expect(await getAxeViolations(page)).toEqual([])
    }
  })

  test('defaults to WCAG AA Neo theme, cycles Neo/Neo Dark/Neo2/System/Light/Dark, and passes strict axe-core in all themes & dialogs', async ({
    page,
    isMobile,
  }) => {
    await page.goto('/')
    await expect(page.locator('html')).toHaveAttribute('data-palette', 'neo')
    await expect(page.locator('html')).toHaveAttribute('data-scheme', 'light')

    // Cycle Neo -> Neo Dark -> Neo2 -> System -> Light -> Dark via the visible theme toggle button
    if (isMobile) {
      await page.locator('[data-action="open-mobile-nav"]').click()
      const mobileDialog = page.locator('#mobile-nav-dialog')
      await expect(mobileDialog).toBeVisible()

      const mobileThemeBtn = mobileDialog.locator('[data-action="cycle-theme"]')
      await expect(mobileThemeBtn).toContainText('Neo')
      await mobileThemeBtn.click()
      await expect(page.locator('html')).toHaveAttribute('data-palette', 'neo')
      await expect(page.locator('html')).toHaveAttribute('data-scheme', 'dark')

      // Strict WCAG 2.1 AA scan (including color-contrast) with open mobile nav drawer in Neo Dark
      expect(await getAxeViolations(page)).toEqual([])

      await mobileThemeBtn.click()
      await expect(page.locator('html')).toHaveAttribute('data-palette', 'neo2')
      await expect(page.locator('html')).toHaveAttribute('data-scheme', 'light')
      expect(await getAxeViolations(page)).toEqual([])

      await mobileThemeBtn.click()
      await expect(page.locator('html')).toHaveAttribute('data-palette', 'neo2')
      await expect(page.locator('html')).toHaveAttribute('data-scheme', 'dark')
      expect(await getAxeViolations(page)).toEqual([])

      await mobileThemeBtn.click()
      await expect(mobileThemeBtn).toContainText('System')
      await mobileThemeBtn.click()
      await expect(page.locator('html')).toHaveAttribute('data-scheme', 'light')
      await mobileThemeBtn.click()
      await expect(page.locator('html')).toHaveAttribute('data-scheme', 'dark')
      await mobileDialog.locator('[data-action="close-mobile-nav"]').click()
    } else {
      const desktopThemeBtn = page.locator('.nav-links-desktop [data-action="cycle-theme"]')
      await expect(desktopThemeBtn).toContainText('Neo')
      await desktopThemeBtn.click()
      await expect(page.locator('html')).toHaveAttribute('data-palette', 'neo')
      await expect(page.locator('html')).toHaveAttribute('data-scheme', 'dark')
      expect(await getAxeViolations(page)).toEqual([])

      await desktopThemeBtn.click()
      await expect(page.locator('html')).toHaveAttribute('data-palette', 'neo2')
      await expect(page.locator('html')).toHaveAttribute('data-scheme', 'light')
      expect(await getAxeViolations(page)).toEqual([])

      await desktopThemeBtn.click()
      await expect(page.locator('html')).toHaveAttribute('data-palette', 'neo2')
      await expect(page.locator('html')).toHaveAttribute('data-scheme', 'dark')
      expect(await getAxeViolations(page)).toEqual([])

      await desktopThemeBtn.click()
      await expect(desktopThemeBtn).toContainText('System')
      await desktopThemeBtn.click()
      await expect(page.locator('html')).toHaveAttribute('data-scheme', 'light')
      await desktopThemeBtn.click()
      await expect(page.locator('html')).toHaveAttribute('data-scheme', 'dark')
    }

    // Verify Dark mode persists across navigation and passes strict axe-core (including color-contrast)
    for (const route of ['/', '/recipes/dessert/creme-brulee', '/recipes/new']) {
      await page.goto(route)
      await expect(page.locator('html')).toHaveAttribute('data-scheme', 'dark')
      expect(await getAxeViolations(page)).toEqual([])
    }

    // Open Ctrl+K command palette in Dark mode and verify strict axe-core WCAG 2.1 AA
    await page.keyboard.press('Control+k')
    await expect(page.locator('#global-search-dialog')).toBeVisible()
    expect(await getAxeViolations(page)).toEqual([])
  })

  test('posts, edits, deletes comments via Tiptap comment preset, renders /notifications, and passes WCAG AA', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Comment mutation flow verified on desktop viewport')

    const cspErrors: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error' && msg.text().toLowerCase().includes('content security policy')) {
        cspErrors.push(msg.text())
      }
    })

    await page.goto('/recipes/dessert/creme-brulee')
    const commentsSection = page.locator('[data-comments-section="true"]')
    await expect(commentsSection).toBeVisible()

    // Progressive-disclosure composer starts collapsed and expands on click
    const composerTrigger = commentsSection.locator('[data-action="expand-composer"]')
    await expect(composerTrigger).toBeVisible()
    await expect(commentsSection.locator('[data-comment-form="true"]')).toBeHidden()
    await composerTrigger.click()
    await expect(commentsSection.locator('[data-comment-form="true"]')).toBeVisible()

    // Verify compact Tiptap comment preset toolbar (inline-only, no headings or lists)
    const commentToolbar = commentsSection.locator('.comment-composer .tiptap-toolbar')
    await expect(commentToolbar.getByRole('button', { name: 'Bold' })).toBeVisible()
    await expect(commentToolbar.getByRole('button', { name: 'Italic' })).toBeVisible()
    await expect(commentToolbar.getByRole('button', { name: 'Strikethrough' })).toBeVisible()
    await expect(commentToolbar.getByRole('button', { name: 'Inline Code' })).toBeVisible()
    await expect(commentToolbar.getByRole('button', { name: 'Link' })).toBeVisible()
    await expect(commentToolbar.getByRole('button', { name: 'H3' })).toHaveCount(0)

    // Post a new comment via Ctrl+Enter keyboard shortcut
    const initialCount = await commentsSection.locator('.comment-card').count()
    const editor = commentsSection.locator('.comment-composer .ProseMirror')
    await editor.click()
    await editor.type('E2E comment with extra vanilla bean!')
    await page.keyboard.press('Control+Enter')

    // Composer collapses back after posting
    await expect(composerTrigger).toBeVisible()

    const thread = commentsSection.locator('.comment-thread').last()
    const parentCard = thread.locator('.comment-card').first()
    await expect(parentCard).toContainText('E2E comment with extra vanilla bean!')
    await expect(commentsSection.locator('#comments-heading')).toContainText(
      `Comments (${initialCount + 1})`,
    )

    // Pick ❤️ via reaction picker, then switch to 🎉 (single-choice), then toggle off
    const reactTrigger = parentCard.locator('[data-react-picker="true"] > summary')
    await reactTrigger.click()
    await parentCard.locator('.comment-react-option[data-emoji="❤️"]').click()
    const heartPill = parentCard.locator('.comment-reaction-pill[data-emoji="❤️"]')
    await expect(heartPill).toBeVisible()
    await expect(heartPill).toHaveAttribute('aria-pressed', 'true')

    await reactTrigger.click()
    await parentCard.locator('.comment-react-option[data-emoji="🎉"]').click()
    await expect(heartPill).toHaveCount(0)
    const partyPill = parentCard.locator('.comment-reaction-pill[data-emoji="🎉"]')
    await expect(partyPill).toBeVisible()
    await expect(partyPill).toContainText('1')

    // Strict WCAG 2.1 AA check with GitHub Discussions card & active reaction pill
    expect(await getAxeViolations(page)).toEqual([])

    // Toggle 🎉 off
    await partyPill.click()
    await expect(partyPill).toHaveCount(0)

    // Post a 1-level reply via direct inline reply field in the sub-thread + Ctrl+Enter
    await expect(parentCard.getByRole('button', { name: 'Reply' })).toHaveCount(0)
    const threadReplyTrigger = thread.locator('[data-action="reply-comment"]')
    await expect(threadReplyTrigger).toBeVisible()
    await expect(threadReplyTrigger).toHaveText('Add a comment or @mention someone...')
    await threadReplyTrigger.click()
    const replyEditor = thread.locator('.comment-reply-form .ProseMirror')
    await expect(replyEditor).toBeVisible()
    await replyEditor.click()
    await replyEditor.type('First-level E2E reply!')
    await page.keyboard.press('Control+Enter')

    const replyCard = thread.locator('.comment-replies .comment-card').last()
    await expect(replyCard).toContainText('First-level E2E reply!')
    await expect(replyCard.getByRole('button', { name: 'Resolve' })).toHaveCount(0)
    await expect(replyCard.getByRole('button', { name: 'Reply' })).toHaveCount(0)
    await expect(thread.locator('[data-subthread-reply-footer="true"]')).toBeVisible()
    await expect(commentsSection.locator('#comments-heading')).toContainText(
      `Comments (${initialCount + 2})`,
    )

    // Resolve parent comment -> stays visible inline for 7 days with ✓ Resolved badge, hides reply field
    await parentCard.getByRole('button', { name: 'Resolve' }).click()
    await expect(parentCard).toHaveClass(/is-resolved/)
    await expect(thread).toHaveClass(/is-resolved/)
    await expect(thread.locator('[data-subthread-reply-footer="true"]')).toBeHidden()
    await expect(parentCard.locator('[data-comment-resolved-badge="true"]')).toContainText('Resolved')
    await expect(parentCard.locator('[data-comment-resolved-meta="true"]')).toContainText('Resolved by @')
    expect(await getAxeViolations(page)).toEqual([])
    await parentCard.getByRole('button', { name: 'Reopen' }).click()
    await expect(parentCard).not.toHaveClass(/is-resolved/)
    await expect(thread.locator('[data-subthread-reply-footer="true"]')).toBeVisible()
    await expect(parentCard.locator('[data-comment-resolved-badge="true"]')).toHaveCount(0)

    // Open ... overflow menu -> Inline Edit on parent comment
    await parentCard.locator('[data-comment-menu="true"] > summary').click()
    await parentCard.getByRole('menuitem', { name: 'Edit' }).click()
    const editEditor = parentCard.locator('.comment-edit-form .ProseMirror')
    await expect(editEditor).toBeVisible()
    await editEditor.click()
    await page.keyboard.press('Control+a')
    await editEditor.type('Updated E2E comment text!')
    await parentCard.getByRole('button', { name: 'Save' }).click()
    await expect(parentCard).toContainText('Updated E2E comment text!')
    await expect(parentCard.locator('.comment-edited')).toBeVisible()

    // Open ... overflow menu -> Cascade-delete parent + reply so repo stays clean
    page.once('dialog', (dialog) => dialog.accept())
    await parentCard.locator('[data-comment-menu="true"] > summary').click()
    await parentCard.getByRole('menuitem', { name: 'Delete' }).click()
    await expect(commentsSection.locator('#comments-heading')).toContainText(
      `Comments (${initialCount})`,
    )

    // Visit /notifications hub and /profile and verify strict WCAG 2.1 AA
    await page.goto('/notifications')
    await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible()
    expect(await getAxeViolations(page)).toEqual([])

    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'My Profile' })).toBeVisible()
    expect(await getAxeViolations(page)).toEqual([])

    expect(cspErrors).toEqual([])
  })
})
