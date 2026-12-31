import assert from 'node:assert/strict';
import { test } from 'node:test';

import { applyCumulativeMistakes, applyMistakesToMessage, generateNaturalMistakes } from '../src/api/services/mistakes-generator.service';

const differences = (a: string, b: string) => [...a].filter((value, i) => value !== [...b][i]).length;

test('cumulative thresholds, protected token deferral and fixed positions across recipient messages', () => {
  const interval = 100;
  const first = applyCumulativeMistakes({ text: 'a'.repeat(75) }, interval, { characters: 0, deferred: 0 }, () => 0);
  assert.equal(first.message.text, 'a'.repeat(75));
  const next = applyCumulativeMistakes({ text: 'a'.repeat(25) }, interval, first.state, () => 0);
  assert.equal(differences(next.message.text, 'a'.repeat(25)), 1);
  assert.deepEqual(next.state, { characters: 100, deferred: 0 });
  const middle = applyCumulativeMistakes({ text: 'a'.repeat(99) }, interval, next.state, () => 0);
  assert.equal(differences(middle.message.text, 'a'.repeat(99)), 0);
  const exact = applyCumulativeMistakes({ text: 'a' }, interval, middle.state, () => 0);
  assert.equal(differences(exact.message.text, 'a'), 1);
  const link = 'https://example.com';
  const deferred = applyCumulativeMistakes({ text: link }, link.length, { characters: 0, deferred: 0 }, () => 0);
  assert.equal(deferred.message.text, link);
  assert.deepEqual(deferred.state, { characters: link.length, deferred: 1 });
  const repaid = applyCumulativeMistakes({ text: 'abc' }, link.length, deferred.state, () => 0);
  assert.equal(differences(repaid.message.text, 'abc'), 1);
  assert.equal(repaid.state.deferred, 0);
  const original = { text: 'a'.repeat(100) + ' https://example.com ' + 'b'.repeat(200) };
  const long = applyCumulativeMistakes(original, 100, { characters: 0, deferred: 0 }, () => 0);
  assert.equal(differences(long.message.text, original.text), 3);
  assert.equal(long.message.text.split(' ')[1], 'https://example.com');
  assert.equal(original.text, 'a'.repeat(100) + ' https://example.com ' + 'b'.repeat(200));
  const many = applyCumulativeMistakes({ text: 'https://example.com' + 'a'.repeat(50) }, 10,
    { characters: 0, deferred: 0 }, () => 0);
  assert.equal(many.state.characters, 69);
  assert.equal(many.message.text, 'https://example.com' + 'a'.repeat(50)); // entire URL remains protected
  assert.equal(many.state.deferred, 6);
  const interactive = { interactive: { body: 'aaaa', nativeFlow: { buttons: [{ id: 'keep-id', url: 'https://example.com' }] } } };
  const changedButtons = applyCumulativeMistakes(interactive, 4, { characters: 0, deferred: 0 }, () => 0);
  assert.equal(differences(changedButtons.message.interactive.body, 'aaaa'), 1);
  assert.deepEqual(changedButtons.message.interactive.nativeFlow, interactive.interactive.nativeFlow);
  const legacy = { enabled: true, minLetters: 1, maxLetters: 1, probability: 100 };
  assert.notEqual(generateNaturalMistakes('abc', legacy, () => 0), 'abc');
  assert.equal(applyMistakesToMessage({ text: 'abc' }, { ...legacy, mode: 'cumulative', charactersPerMistake: 1 }).text, 'abc');
});

test('settings validation requires a positive cumulative interval while preserving legacy mode', async () => {
  const { default: Ajv } = await import('ajv');
  const { settingsTemplateCreateSchema } = await import('../src/validate/settingsTemplate.schema');
  const validate = new Ajv({ strict: false }).compile(settingsTemplateCreateSchema);
  const legacy = { enabled: true, minLetters: 1, maxLetters: 2, probability: 5 };
  const template = (mistakesGenerator: unknown) => ({ name: 'synthetic', settings: { mistakesGenerator } });
  assert.equal(validate(template(legacy)), true);
  assert.equal(validate(template({ ...legacy, mode: 'cumulative', charactersPerMistake: 100 })), true);
  assert.equal(validate(template({ ...legacy, mode: 'cumulative' })), false);
  assert.equal(validate(template({ ...legacy, mode: 'cumulative', charactersPerMistake: 0 })), false);
});
test('cumulative mistakes count but never alter the opt-out suffix', () => {
  const suffix = 'To opt out, reply STOP.';
  const input = { conversation: 'Hello friend\n' + suffix };
  const result = applyCumulativeMistakes(input, 1, { characters: 0, deferred: 0 }, () => 0, suffix);
  assert.ok(result.message.conversation.endsWith(suffix));
  assert.equal(result.state.characters, [...input.conversation].length);
  assert.ok(result.state.deferred > 0);
});
