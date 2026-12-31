import assert from 'node:assert/strict';
import { SettingsTemplateService } from '../src/api/services/settings-template.service';
import { resolveSettingsTemplate } from '../src/api/services/settings-template-resolution';

async function main() {
  const templates = new Map([
    ['instance', { id: 'instance', settings: { localReadTtlSeconds: 10 } }],
    ['group', { id: 'group', settings: { localReadTtlSeconds: 20 } }],
    ['contact', { id: 'contact', settings: { localReadTtlSeconds: 30 } }],
    ['request', { id: 'request', settings: { localReadTtlSeconds: 40 } }],
  ]);
  const bindings = new Map([
    ['instance:', { Template: templates.get('instance')! }],
    ['group:123@g.us', { Template: templates.get('group')! }],
    ['contact:456@s.whatsapp.net', { Template: templates.get('contact')! }],
  ]);
  const lookup = {
    getTemplate: async (id: string) => templates.get(id) ?? null,
    getBinding: async (scope: 'instance' | 'group' | 'contact', target: string) => bindings.get(`${scope}:${target}`) ?? null,
  };
  assert.equal((await resolveSettingsTemplate(lookup))?.localReadTtlSeconds, 10);
  assert.equal((await resolveSettingsTemplate(lookup, '123@g.us'))?.localReadTtlSeconds, 20);
  assert.equal((await resolveSettingsTemplate(lookup, '456@s.whatsapp.net'))?.localReadTtlSeconds, 30);
  assert.equal((await resolveSettingsTemplate(lookup, '123@g.us', 'request'))?.localReadTtlSeconds, 40);
  assert.equal((await resolveSettingsTemplate(lookup, 'unassigned@s.whatsapp.net'))?.localReadTtlSeconds, 10);
  templates.get('instance')!.settings.localReadTtlSeconds = 11;
  assert.equal((await resolveSettingsTemplate(lookup))?.localReadTtlSeconds, 11);
  const legacy = { id: 'legacy', name: 'Old name', settings: { automationSafety: { enabled: false, typing: { enabled: false, minMs: 1200, maxMs: 1800 }, rateLimit: { instancePerHour: 3 } } } };
  const writes: any[] = [];
  const binding = { Template: legacy };
  const service = new SettingsTemplateService({
    instance: { findUnique: async () => ({ id: 'i' }) },
    settingsTemplate: { findUnique: async () => legacy, findMany: async () => [legacy],
      update: async ({ data }: any) => { writes.push(data); return { ...legacy, ...data }; },
      create: async ({ data }: any) => { writes.push(data); return { id: 'new', ...data }; },
    },
    settingsTemplateBinding: { findMany: async () => [binding], findUnique: async () => binding, upsert: async () => binding },
  } as any);
  for (const settings of [
    (await service.get('legacy')).settings,
    (await service.list())[0].settings,
    (await service.bindingsByName('i'))[0].Template.settings,
    (await service.assignByName('i', 'legacy', 'instance')).Template.settings,
    await service.resolve('i'),
    (await service.edit('legacy', 'New name')).settings,
    (await service.create('new', legacy.settings)).settings,
    (await service.edit('legacy', undefined, legacy.settings)).settings,
    (await service.duplicate('legacy', 'copy')).settings,
  ] as any[]) {
    assert.equal('enabled' in settings.automationSafety, false);
    assert.equal(settings.automationSafety.rateLimit.instancePerHour, 3);
    assert.equal(settings.automationSafety.duplicate.enabled, true);
    assert.deepEqual([settings.automationSafety.typing.enabled, settings.automationSafety.typing.minMs, settings.automationSafety.typing.maxMs], [true, 1200, 1800]);
  }
  assert.deepEqual(writes[0], { name: 'New name' }); // Rename alone does not rewrite concurrent settings.
  for (const write of writes.slice(1)) {
    assert.equal('enabled' in write.settings.automationSafety, false);
    assert.equal(write.settings.automationSafety.rateLimit.instancePerHour, 3);
    assert.equal(write.settings.automationSafety.typing.minMs, 1200);
  }
  console.log('settings template hierarchy tests passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
