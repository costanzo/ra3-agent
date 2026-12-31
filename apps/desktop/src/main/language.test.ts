import { readRecording } from './bot-recording';
import { manualEntry } from './command-labels';
import { orders, commandText } from '../i18n/orders';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gameCatalog } from '../../../../framework/sdk/src/catalog';
import { englishObject, englishProtocol } from '@runtime/game-english';
import { dictionaries, i18n, tr, timeFormat } from '../i18n';
import { isPreference, resolveLanguage } from '../i18n/languages';
import { callsign, gameName } from '../i18n/game';
import { LanguageSettings } from './language';

test('resolve the first supported system language, with English fallback and explicit overrides', () => {
  for (const bad of [undefined, null, {}, 42, 'en', 'zh', 'constructor', '__proto__', 'fr-FR']) {
    assert.equal(isPreference(bad), false);
    assert.deepEqual(resolveLanguage(bad, ['fr', 'ZH_Hant_TW', 'en-CA']), {
      preference: 'system',
      system: 'zh-CN',
      locale: 'zh-CN',
    });
  }
  assert.equal(resolveLanguage('system', ['en-GB', 'zh-CN']).locale, 'en-US');
  assert.equal(resolveLanguage('system', ['ja', 'fr']).locale, 'en-US');
  assert.equal(resolveLanguage('system', []).locale, 'en-US');
  assert.equal(resolveLanguage('zh-CN', ['en']).locale, 'zh-CN');
});

test('upgrades preserve custom directories and unknown settings, conflicts leave the active choice intact', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ra3-language-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'settings.json');
  const user = {
    botsDirectory: join(directory, 'my bots'),
    recordingsDirectory: join(directory, '录制'),
    future: { value: 42 },
  };
  let os = 'en-GB';
  const open = () => new LanguageSettings(path, () => [os]);
  const initial = open();
  assert.equal((await initial.load()).locale, 'en-US');
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  const original = JSON.stringify(user);
  await writeFile(path, original);
  const upgraded = open();
  assert.equal((await upgraded.load()).preference, 'system');
  await assert.rejects(upgraded.save('constructor'));
  assert.equal(await readFile(path, 'utf8'), original);
  await upgraded.save('zh-CN');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { ...user, uiLanguage: 'zh-CN' });
  const reopened = open();
  assert.equal((await reopened.load()).locale, 'zh-CN');
  assert.equal((await reopened.save('system')).locale, 'en-US');
  os = 'zh-HK';
  assert.equal((await open().load()).locale, 'zh-CN');
  await writeFile(path, original);
  await assert.rejects(reopened.save('en-US'));
  assert.equal(reopened.state.preference, 'system');
  assert.equal(await readFile(path, 'utf8'), original);
  await writeFile(path, '{');
  const damaged = open();
  await assert.rejects(damaged.load());
  await assert.rejects(damaged.save('zh-CN'));
  assert.equal(await readFile(path, 'utf8'), '{');
});

test('offline resources have matching keys and variables, localized dates and native confirmation counts', async t => {
  t.after(() => {
    void i18n.changeLanguage('zh-CN');
  });
  const base = dictionaries['en-US'];
  const variables = (value: string) => [...value.matchAll(/{{([a-zA-Z0-9_]+)}}/g)].map(m => m[1]).sort();
  const day = timeFormat({ dateStyle: 'long' });
  const date = new Date(2026, 7, 6);
  for (const [locale, messages] of Object.entries(dictionaries)) {
    const expected = new Set(Object.keys(base).filter(key => !key.startsWith('native.recycleClips_')));
    for (const form of new Intl.PluralRules(locale).resolvedOptions().pluralCategories)
      expected.add('native.recycleClips_' + form);
    assert.deepEqual(new Set(Object.keys(messages)), expected);
    for (const [key, value] of Object.entries(messages)) {
      assert.ok(value.trim(), key);
      assert.deepEqual(
        variables(value),
        variables(base[key as keyof typeof base] ?? base['native.recycleClips_other']),
        key,
      );
    }
    await i18n.changeLanguage(locale);
    assert.equal(day.format(date), new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(date));
    assert.match(tr('native.recycleClips', { count: 1 }), locale === 'en-US' ? /1 associated recording / : /1 段录制/);
    assert.match(tr('native.recycleClips', { count: 3 }), locale === 'en-US' ? /3 associated recordings / : /3 段录制/);
  }
});

test('English game terminology covers the catalog and leaves unknown names intact', async t => {
  t.after(() => {
    void i18n.changeLanguage('zh-CN');
  });
  await i18n.changeLanguage('en-US');
  for (const unit of gameCatalog.units) assert.equal(gameName(unit.name, unit.template), unit.english, unit.name);
  for (const obj of gameCatalog.objects.filter(obj => obj.category === 'building'))
    assert.ok(englishObject(obj.id), obj.template);
  for (const protocol of gameCatalog.protocols) assert.ok(englishProtocol(protocol.id), protocol.name);
  assert.equal(gameName('部署建造场'), 'Deploy Construction Yard');
  assert.equal(gameName('部署前哨站'), 'Deploy Command Hub');
  assert.equal(gameName('目标指示器'), 'Target painter');
  assert.equal(gameName('需要二级盟军许可'), 'Requires Heightened Clearance');
  assert.equal(gameName('自定义名字'), '自定义名字');
  assert.equal(callsign('鹰眼一队'), 'Hawkeye 1');
});

test('commands keep their target and action across language switches without retaining snapshots', async t => {
  t.after(() => {
    void i18n.changeLanguage('zh-CN');
  });
  const order = { matchId: 'one', unitId: '42', action: { type: 'move', direction: 'right' } } as const;
  const entry = {
    ...manualEntry(order, null, () => '杰克 · 维和步兵'),
    id: 1,
    createdAt: 123,
    state: 'queued' as const,
  };
  assert.equal(commandText(entry).target, '杰克 · 维和步兵');
  assert.equal(commandText(entry).action, '向右移动');
  await i18n.changeLanguage('en-US');
  assert.equal(commandText(entry).target, 'Jack · Peacekeeper');
  assert.equal(commandText(entry).action, 'Move right');
  assert.equal(entry.targetId, '42');
  assert.equal(
    orders().describe({ type: 'set_stance', unitId: '42', stance: 'hold_fire' }),
    '42 Change stance Hold fire',
  );
  assert.deepEqual(order.action, { type: 'move', direction: 'right' });
});

test('malformed clips keep the original line number and validation in both languages', async t => {
  t.after(() => {
    void i18n.changeLanguage('zh-CN');
  });
  const dir = await mkdtemp(join(tmpdir(), 'ra3-language-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'broken.jsonl');
  await writeFile(path, 'null\n');
  await assert.rejects(readRecording(path), /回放第 1 行 · 无效的回放记录/);
  await i18n.changeLanguage('en-US');
  await assert.rejects(readRecording(path), /Replay line 1 · Invalid replay record/);
});
