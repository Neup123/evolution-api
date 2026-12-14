import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export async function testManagerBrowser({ base, apiKey, requestTemplates, lookupFixtures }) {
  assert.equal(new URL(base).hostname, '127.0.0.1', 'Loopback fixture only');
  const root = process.env.PLAYWRIGHT_FIXTURE_ROOT;
  assert(root, 'Set PLAYWRIGHT_FIXTURE_ROOT to the disposable browser installation');
  const { chromium } = createRequire(resolve(root, 'package.json'))('playwright');
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
    args: ['--no-sandbox'],
  });
  const errors = [];
  const checks = [];
  const blockedOrigins = new Set();
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    page.on('pageerror', e => errors.push(e.message.replaceAll(apiKey, '[FIXTURE_KEY]')));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === base) return route.continue();
      blockedOrigins.add(url.origin);
      return route.abort();
    });
    const check = (name) => { checks.push(name); console.log('MANAGER_BROWSER_CHECK ' + name); };
    const byName = name => page.locator('input[name="' + name + '"]');
    await page.goto(base + '/manager/login', { waitUntil: 'domcontentloaded' });
    await page.locator('#login-serverUrl').fill(base);
    await page.locator('#login-apiKey').fill(apiKey);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(base + '/manager/', { timeout: 15000 });
    check('actual-login-with-fixture-api-key');
    await page.goto(base + '/manager/settings-templates', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'New template' }).click();
    if (lookupFixtures) {
      const { a, b, contact, group, other } = lookupFixtures;
      const source = page.getByLabel('Find recipients and cache methods in an instance');
      await source.selectOption(a);
      const blocked = page.getByRole('group', { name: 'Blocked recipients' });
      const allowed = page.getByRole('group', { name: 'Allowed recipients' });
      await blocked.getByRole('searchbox', { name: 'Search saved contacts' }).fill('Fixture Alice');
      await blocked.getByRole('combobox', { name: 'Choose contact' }).selectOption(contact);
      await blocked.getByRole('button', { name: 'Add recipient' }).click();
      assert.equal(await blocked.locator('span[title="' + contact + '"]').textContent(), 'Fixture Alice · +' + contact.split('@')[0]);
      await allowed.getByLabel('Recipient type').selectOption('group');
      await allowed.getByRole('combobox', { name: 'Choose group' }).selectOption(group);
      await allowed.getByRole('button', { name: 'Add recipient' }).click();
      assert.equal(await allowed.locator('span[title="' + group + '"]').textContent(), 'Fixture Community');
      check('actual-saved-contact-and-group-name-lookup');
      const cache = page.getByRole('group', { name: 'Custom cache times' });
      await cache.getByLabel('Cached operation').selectOption('groupMetadata');
      await cache.getByLabel('Cache time in seconds').fill('120');
      await cache.getByRole('button', { name: 'Add rule' }).click();
      await source.selectOption(b);
      const choices = blocked.getByRole('combobox', { name: 'Choose contact' });
      await choices.locator('option[value="' + other + '"]').waitFor({ state: 'attached' });
      assert.equal(await choices.locator('option[value="' + contact + '"]').count(), 0);
      check('actual-lookup-switch-isolates-instance-contacts');
      await byName('name').fill('browser-lookup-template');
      await page.getByRole('button', { name: 'Save template' }).click();
      const card = page.locator('article').filter({ has: page.getByRole('heading', { name: 'browser-lookup-template', exact: true }) });
      await card.waitFor();
      const rows = await requestTemplates();
      assert.equal(rows.length, 1);
      assert.deepEqual(rows[0].settings.automationSafety.suppression.recipients, [contact]);
      assert.deepEqual(rows[0].settings.automationSafety.suppression.allowedRecipients, [group]);
      assert.deepEqual(rows[0].settings.localReadTtlOverrides, { groupMetadata: 120 });
      check('actual-recipient-and-cache-rule-persistence');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await card.getByRole('button', { name: 'Edit', exact: true }).click();
      await source.selectOption(a);
      await blocked.locator('span[title="' + contact + '"]').filter({ hasText: 'Fixture Alice · +' + contact.split('@')[0] }).waitFor();
      await allowed.locator('span[title="' + group + '"]').filter({ hasText: 'Fixture Community' }).waitFor();
      await cache.getByText('group Metadata · 120 s', { exact: true }).waitFor();
      check('actual-readable-values-after-reload');
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();

      // Exercise the real instance settings assignment screen, not a component
      // fixture. Both instances are closed and contain only synthetic contacts.
      const { requestBindings } = lookupFixtures;
      assert.equal(typeof requestBindings, 'function');
      const templateId = rows[0].id;
      const visitInstance = async (id) => {
        await page.goto(base + '/manager/instance/' + encodeURIComponent(id) + '/settings', { waitUntil: 'domcontentloaded' });
        await page.getByRole('heading', { name: 'Settings template assignments' }).waitFor();
      };
      const templateSelect = page.getByRole('combobox', { name: 'Settings template', exact: true });
      const scopeSelect = page.getByRole('combobox', { name: 'Assignment scope', exact: true });
      const assignButton = page.getByRole('button', { name: 'Assign template', exact: true });
      const row = target => page.locator('span[title="' + target + '"]').locator('xpath=../..');
      const bindingShape = list => list.map(item => ({ scope: item.scope, target: item.target, templateId: item.templateId }))
        .sort((left, right) => left.scope.localeCompare(right.scope));

      await visitInstance(a);
      await templateSelect.selectOption(templateId);
      await scopeSelect.selectOption('contact');
      await page.getByRole('searchbox', { name: 'Search saved contacts' }).fill('Fixture Alice');
      await page.getByRole('combobox', { name: 'Choose contact' }).selectOption(contact);
      await assignButton.click();
      await row(contact).getByRole('button', { name: 'Unassign', exact: true }).waitFor();
      assert.equal(await row(contact).locator('span[title="' + contact + '"]').textContent(), 'Fixture Alice · +' + contact.split('@')[0]);
      await scopeSelect.selectOption('group');
      await page.getByRole('searchbox', { name: 'Search saved groups' }).fill('Fixture Community');
      await page.getByRole('combobox', { name: 'Choose group' }).selectOption(group);
      await assignButton.click();
      await row(group).getByRole('button', { name: 'Unassign', exact: true }).waitFor();
      assert.equal(await row(group).locator('span[title="' + group + '"]').textContent(), 'Fixture Community');
      await scopeSelect.selectOption('instance');
      await assignButton.click();
      const defaultRow = page.locator('strong').filter({ hasText: 'browser-lookup-template' }).locator('xpath=..')
        .filter({ hasText: '· instance' }).locator('xpath=..');
      await defaultRow.getByRole('button', { name: 'Unassign', exact: true }).waitFor();
      assert.deepEqual(bindingShape(await requestBindings(a)), [
        { scope: 'contact', target: contact, templateId },
        { scope: 'group', target: group, templateId },
        { scope: 'instance', target: '', templateId },
      ]);
      check('actual-instance-template-assignments-persist-exact-targets');

      await page.reload({ waitUntil: 'domcontentloaded' });
      await row(contact).getByRole('button', { name: 'Unassign', exact: true }).waitFor();
      assert.equal(await row(contact).locator('span[title="' + contact + '"]').textContent(), 'Fixture Alice · +' + contact.split('@')[0]);
      assert.equal(await row(group).locator('span[title="' + group + '"]').textContent(), 'Fixture Community');
      check('actual-assigned-friendly-labels-survive-reload');

      await visitInstance(b);
      await templateSelect.selectOption(templateId);
      await scopeSelect.selectOption('contact');
      const bChoices = page.getByRole('combobox', { name: 'Choose contact' });
      await bChoices.locator('option[value="' + other + '"]').waitFor({ state: 'attached' });
      assert.equal(await bChoices.locator('option[value="' + contact + '"]').count(), 0);
      assert.equal(await page.getByRole('button', { name: 'Unassign', exact: true }).count(), 0);
      assert.deepEqual(await requestBindings(b), []);
      assert.equal((await requestBindings(a)).length, 3);
      check('actual-assignment-and-recipient-isolation-across-instances');

      await visitInstance(a);
      for (const binding of [row(contact), row(group), defaultRow]) {
        await binding.getByRole('button', { name: 'Unassign', exact: true }).click();
        await binding.waitFor({ state: 'hidden' });
      }
      assert.deepEqual(await requestBindings(a), []);
      assert.deepEqual(await requestBindings(b), []);
      check('actual-unassign-removes-only-the-target-binding');

      await page.goto(base + '/manager/settings-templates', { waitUntil: 'domcontentloaded' });
      await card.waitFor();
      page.once('dialog', dialog => dialog.accept());
      await card.getByRole('button', { name: 'Delete', exact: true }).click();
      await card.waitFor({ state: 'hidden' });
      assert.deepEqual(await requestTemplates(), []);
      assert.deepEqual(errors, []);
      console.log('MANAGER_LOOKUP_BROWSER_GATE_OK ' + JSON.stringify({ checks, blockedExternalOrigins: [...blockedOrigins], noExternalTraffic: true }));
      return;
    }
    await page.getByText('The server allows one send at a time per instance.', { exact: false }).waitFor();
    assert.equal(await page.getByText('Concurrent sends', { exact: true }).count(), 0);
    await byName('name').fill('browser-staging-template');
    await byName('localReadTtlSeconds').fill('321');
    await page.getByRole('button', { name: 'Save template' }).click();
    const card = name => page.locator('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
    await card('browser-staging-template').waitFor();
    let rows = await requestTemplates();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'browser-staging-template');
    assert.equal(rows[0].settings.localReadTtlSeconds, 321);
    assert.equal(rows[0].settings.automationSafety.rateLimit.maxConcurrentSends, 1);
    check('actual-create-and-persist-one-send-policy');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await card('browser-staging-template').getByRole('button', { name: 'Edit', exact: true }).click();
    assert.equal(await byName('localReadTtlSeconds').inputValue(), '321');
    await byName('localReadTtlSeconds').fill('654');
    await page.getByRole('button', { name: 'Save template' }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    rows = await requestTemplates();
    assert.equal(rows[0].settings.localReadTtlSeconds, 654);
    check('actual-edit-after-reload');
    page.once('dialog', dialog => dialog.accept('browser-staging-copy'));
    await card('browser-staging-template').getByRole('button', { name: 'Duplicate', exact: true }).click();
    await card('browser-staging-copy').waitFor();
    rows = await requestTemplates();
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0].settings, rows[1].settings);
    check('actual-duplicate');
    for (const name of ['browser-staging-copy', 'browser-staging-template']) {
      page.once('dialog', dialog => dialog.accept());
      await card(name).getByRole('button', { name: 'Delete', exact: true }).click();
      await card(name).waitFor({ state: 'hidden' });
    }
    assert.deepEqual(await requestTemplates(), []);
    check('actual-delete-and-empty-list');
    assert.deepEqual(errors, []);
    console.log('MANAGER_BROWSER_GATE_OK ' + JSON.stringify({ checks, blockedExternalOrigins: [...blockedOrigins], noExternalTraffic: true }));
  } finally { await browser.close(); }
}
