import { expect, test } from '@playwright/test';
import { config, createFunnel, editConfig, publish, saveDraft, signIn } from './helpers';

test.describe('funnel lifecycle', () => {
  test('create → check → save → publish → visitors see only the published version', async ({ page }) => {
    const ws = await signIn(page);
    await createFunnel(page, 'Yoga quiz');
    await expect(page.getByText('/yoga-quiz')).toBeVisible();
    await expect(page.getByText('never published')).toBeVisible();
    await expect(page.getByTestId('json-status')).toHaveText(/Valid: ready to publish/);

    // Visitors cannot see a funnel that was never published.
    const before = await page.request.get(`/api/public/funnels/${ws}/yoga-quiz`);
    expect(before.status()).toBe(404);

    // The template is ready, but a fresh funnel has no published version yet.
    await publish(page, 1);

    const v1 = await page.request.get(`/api/public/funnels/${ws}/yoga-quiz`);
    expect(v1.status()).toBe(200);
    expect((await v1.json()).version).toBe(1);
    expect(['MISS', 'HIT']).toContain(v1.headers()['x-cache']);
    // The worker deletes the pointer once more right after publish (the outbox job), so a read can still be a MISS
    // for a moment; after that the cache stays warm.
    await expect.poll(async () => (await page.request.get(`/api/public/funnels/${ws}/yoga-quiz`)).headers()['x-cache']).toBe('HIT');

    // A saved draft is private until it is published.
    await editConfig(page, (d) => (d.theme.primary = '#ff0066'));
    await saveDraft(page);
    await expect(page.getByText('unpublished changes')).toBeVisible();
    expect((await (await page.request.get(`/api/public/funnels/${ws}/yoga-quiz`)).json()).config.theme.primary).not.toBe('#ff0066');

    await publish(page, 2);
    const v2 = await (await page.request.get(`/api/public/funnels/${ws}/yoga-quiz`)).json();
    expect(v2.version).toBe(2);
    expect(v2.config.theme.primary).toBe('#ff0066');

    // The list shows the live version.
    await page.getByRole('link', { name: '← Funnels' }).click();
    await expect(page.getByText('v2 live')).toBeVisible();
  });

  test('broken JSON cannot be saved; a broken graph can be saved but not published', async ({ page }) => {
    await signIn(page);
    await createFunnel(page, 'Broken one');
    const save = page.getByRole('button', { name: 'Save draft' });
    const publishButton = page.getByRole('button', { name: 'Publish' });

    await config(page).fill('{ "steps": [');
    await expect(page.getByText(/Invalid JSON/)).toBeVisible();
    await expect(save).toBeDisabled();

    await config(page).fill(JSON.stringify(JSON.parse('{}')));
    await expect(save).toBeDisabled(); // wrong shape

    await page.reload();
    await editConfig(page, (d) => d.routes.push({ from: 'goal', to: 'nowhere' }));
    await expect(page.getByTestId('json-status')).toHaveText(/graph problems?: can be saved, not published/);
    await saveDraft(page);
    await expect(publishButton).toBeDisabled();

    await editConfig(page, (d) => (d.routes = d.routes.filter((r: { to: string }) => r.to !== 'nowhere')));
    await saveDraft(page);
    await expect(page.getByTestId('json-status')).toHaveText(/Valid: ready to publish/);
    await publish(page, 1);
  });

  test('a second tab gets a conflict instead of overwriting, and can load the latest version', async ({ page, context }) => {
    await signIn(page);
    await createFunnel(page, 'Shared');
    const second = await context.newPage();
    await second.goto(page.url());
    await expect(config(second)).toBeVisible();

    await page.getByLabel('Name').fill('Shared (first tab)');
    await saveDraft(page);

    await second.getByLabel('Name').fill('Shared (second tab)');
    await second.getByRole('button', { name: 'Save draft' }).click();
    await expect(second.getByText('Someone else saved this funnel while you were editing.')).toBeVisible();
    await second.getByRole('button', { name: 'Load their version' }).click();
    await expect(second.getByLabel('Name')).toHaveValue('Shared (first tab)');
  });

  test('names without Latin letters still get a working funnel; blank names get a clear message', async ({ page }) => {
    await signIn(page);
    await page.getByRole('button', { name: 'Create funnel' }).click();
    await expect(page.locator('.error[role="alert"]')).toHaveText('Enter a name for the funnel');

    await createFunnel(page, '  Привіт світ  ');
    await expect(page.getByText(/\/funnel-[a-z0-9]+ · (no edits saved yet|\d+ saved edits?)/)).toBeVisible();
    await expect(page.getByLabel('Name')).toHaveValue('Привіт світ'); // stored trimmed

    // An empty name cannot be saved: the editor says why instead of a round trip to a 422.
    await page.getByLabel('Name').fill('   ');
    await expect(page.getByText('Enter a name')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save draft' })).toBeDisabled();
  });

  test('the editor stacks into one column on a phone', async ({ page }) => {
    await signIn(page);
    await createFunnel(page, 'Phone');
    await page.setViewportSize({ width: 375, height: 800 });
    const json = await page.getByLabel('Config (JSON)').boundingBox();
    const checks = await page.getByRole('heading', { name: 'Fields' }).boundingBox();
    expect(checks!.y).toBeGreaterThan(json!.y + json!.height); // below, not beside
    expect(json!.width).toBeGreaterThan(220); // the text area beside its line numbers; ~100 px in two columns
  });

  test('publishing from a stale tab is refused, so nobody ships a draft they have not seen', async ({ page, context }) => {
    await signIn(page);
    await createFunnel(page, 'Stale publish');
    const second = await context.newPage();
    await second.goto(page.url());
    await expect(config(second)).toBeVisible();

    await second.getByLabel('Name').fill('Changed in tab B');
    await saveDraft(second);

    await page.getByRole('button', { name: 'Publish' }).click();
    await expect(page.getByText('Someone else saved this funnel while you were editing.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Publish' })).toBeDisabled();
    await page.getByRole('button', { name: 'Load their version' }).click();
    await expect(page.getByLabel('Name')).toHaveValue('Changed in tab B');
    await publish(page, 1);
  });

  test('funnel names must be unique inside a workspace', async ({ page }) => {
    const ws = await signIn(page);
    await createFunnel(page, 'Twins');
    await page.goto(`/admin/${ws}`);
    await page.getByLabel('New funnel').fill('Twins');
    await page.getByRole('button', { name: 'Create funnel' }).click();
    await expect(page.locator('.error[role="alert"]')).toHaveText('A funnel with this name already exists');
  });

  test('different names that map to the same URL both get created', async ({ page }) => {
    const ws = await signIn(page);
    await createFunnel(page, 'Yoga!');
    await expect(page.getByText(/^\/yoga · (no edits saved yet|\d+ saved edits?)/)).toBeVisible();
    await page.goto(`/admin/${ws}`);
    await expect(page.getByText('Yoga!')).toBeVisible(); // the list is loaded, so the slug clash is detected
    await createFunnel(page, 'Yoga?');
    await expect(page.getByText(/^\/yoga-[a-z0-9]{6} · (no edits saved yet|\d+ saved edits?)/)).toBeVisible();
  });
});
