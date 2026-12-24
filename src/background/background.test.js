const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PRESETS_SOURCE = fs.readFileSync(path.join(__dirname, '../shared/presets.js'), 'utf8');
const EN_MESSAGES = JSON.parse(fs.readFileSync(path.join(__dirname, '../../_locales/en/messages.json'), 'utf8'));
const BACKGROUND_SOURCE = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createHarness({ failDynamicUpdates = 0, setDelay = () => 0 } = {}) {
  const storage = { qdr: '', keepSetting: true };
  const appliedUpdates = [];
  const listeners = {};
  let remainingDynamicFailures = failDynamicUpdates;

  const chrome = {
    runtime: {
      id: 'searchclock-test',
      onInstalled: { addListener: (fn) => { listeners.installed = fn; } },
      onStartup: { addListener: (fn) => { listeners.startup = fn; } },
      onMessage: { addListener: (fn) => { listeners.message = fn; } },
    },
    storage: {
      sync: {
        get: async (defaults) => ({ ...defaults, ...storage }),
        set: async (updates) => {
          await delay(setDelay(updates));
          const changes = {};
          for (const [key, value] of Object.entries(updates)) {
            if (storage[key] !== value) {
              changes[key] = { oldValue: storage[key], newValue: value };
              storage[key] = value;
            }
          }
          if (Object.keys(changes).length > 0) {
            queueMicrotask(() => listeners.storageChanged?.(changes, 'sync'));
          }
        },
      },
      onChanged: { addListener: (fn) => { listeners.storageChanged = fn; } },
    },
    declarativeNetRequest: {
      updateDynamicRules: async (options) => {
        if (remainingDynamicFailures > 0) {
          remainingDynamicFailures--;
          throw new Error('DNR failed');
        }
        appliedUpdates.push(options);
      },
    },
    action: {
      onClicked: { addListener: (fn) => { listeners.action = fn; } },
      setBadgeBackgroundColor: async () => {},
      setBadgeText: async () => {},
      setTitle: async () => {},
    },
    tabs: { create: async () => {} },
  };

  const context = vm.createContext({
    chrome,
    clearTimeout,
    console: { warn: () => {} },
    importScripts: () => {},
    // 実体は ui-localizer.js。ここでは en 辞書を引くだけの代役で、キー欠落も検出する
    Localizer: {
      ready: Promise.resolve(),
      ensureFresh: async () => {},
      onChange: () => {},
      t: (key, subs) => {
        const entry = EN_MESSAGES[key];
        assert.ok(entry, `en に無いキー: ${key}`);
        return entry.message.replace(/\$[A-Z]+\$/g, subs ?? '');
      },
    },
    queueMicrotask,
    setTimeout,
  });
  vm.runInContext(PRESETS_SOURCE, context, { filename: 'presets.js' });
  vm.runInContext(BACKGROUND_SOURCE, context, { filename: 'background.js' });

  const send = (msg, sender = { id: chrome.runtime.id }) => new Promise((resolve) => {
    const handled = listeners.message(msg, sender, resolve);
    if (handled === undefined) resolve('ignored');
  });

  return { storage, appliedUpdates, send, install: () => listeners.installed(), startup: () => listeners.startup() };
}

function lastAppliedQdr(appliedUpdates) {
  const call = appliedUpdates.at(-1);
  const addRule = call?.addRules?.find((rule) => rule.id === 1);
  const value = addRule?.action?.redirect?.transform?.queryTransform?.addOrReplaceParams?.[0]?.value;
  return value?.replace('qdr:', '') ?? '';
}

test('連続 updateQdr はストレージと DNR の両方で最後の選択が勝つ', async () => {
  const harness = createHarness({
    setDelay: (updates) => updates.qdr === 'd' ? 30 : 0,
  });

  const first = harness.send({ type: 'updateQdr', qdr: 'd' });
  const second = harness.send({ type: 'updateQdr', qdr: 'y' });
  const responses = await Promise.all([first, second]);
  await delay(50);

  assert.deepEqual(responses.map((response) => response.done), [true, true]);
  assert.equal(harness.storage.qdr, 'y');
  assert.equal(lastAppliedQdr(harness.appliedUpdates), 'y');
});

test('維持モード変更も同じキューで qdr と keepSetting を保存する', async () => {
  const harness = createHarness();
  const response = await harness.send({
    type: 'updateKeepSetting',
    qdr: 'm3',
    keepSetting: true,
  });
  await delay(10);

  assert.equal(response.done, true);
  assert.deepEqual(harness.storage, { qdr: 'm3', keepSetting: true });
  assert.equal(lastAppliedQdr(harness.appliedUpdates), 'm3');
});

test('更新時に、旧版が残した「期間なしの維持」だけを解除する', async () => {
  const empty = createHarness();
  await empty.install();
  assert.deepEqual(empty.storage, { qdr: '', keepSetting: false });

  const kept = createHarness();
  kept.storage.qdr = 'w';
  await kept.install();
  assert.deepEqual(kept.storage, { qdr: 'w', keepSetting: true });
  assert.equal(lastAppliedQdr(kept.appliedUpdates), 'w');
});

test('既に期間を持つ tbs（qdr・Google の「期間を指定」）には維持中の期間を足さない', async () => {
  const harness = createHarness();
  await harness.send({ type: 'updateQdr', qdr: 'w' });
  const skipRule = harness.appliedUpdates.at(-1).addRules.find((rule) => rule.id === 2);
  const skips = (query) => new RegExp(skipRule.condition.regexFilter).test(`https://www.google.com/search?${query}`);

  assert.equal(skipRule.action.type, 'allow');
  assert.equal(skips('q=a&tbs=qdr:y'), true);
  assert.equal(skips('q=a&tbs=cdr:1,cd_min:1/1/2020,cd_max:12/31/2020'), true);
  assert.equal(skips('q=a&tbs=cdr%3A1%2Ccd_min%3A1%2F1%2F2020'), true);
  assert.equal(skips('tbs=sbd:1,cdr:1,cd_min:1/1/2020&q=a'), true);
  assert.equal(skips('q=a&tbs=isz:l'), false);
  assert.equal(skips('q=cdr:1'), false);
});

test('DNR 更新失敗は done:false を返し、保存済み設定から再試行できる', async () => {
  const harness = createHarness({ failDynamicUpdates: 1 });
  const response = await harness.send({ type: 'updateQdr', qdr: 'y3' });
  await delay(20);

  assert.equal(response.done, false);
  assert.equal(response.error, 'settings update failed');
  assert.equal(harness.storage.qdr, 'y3');
  assert.equal(lastAppliedQdr(harness.appliedUpdates), 'y3');
});

test('起動時・更新時の DNR 更新失敗は、設定が変わらなくても一度だけやり直す', async () => {
  for (const event of ['startup', 'install']) {
    const harness = createHarness({ failDynamicUpdates: 1 });
    harness.storage.qdr = 'w';
    await harness[event]();
    assert.equal(lastAppliedQdr(harness.appliedUpdates), 'w', event);

    const broken = createHarness({ failDynamicUpdates: 2 });
    broken.storage.qdr = 'w';
    await broken[event]();
    assert.equal(broken.appliedUpdates.length, 0, event);
  }
});

test('他の拡張からの送信と、対応外の値は保存しない', async () => {
  const harness = createHarness();
  const before = { ...harness.storage };
  assert.equal(await harness.send({ type: 'updateQdr', qdr: 'd' }, { id: 'other' }), 'ignored');
  assert.equal(await harness.send({ type: 'unknown', qdr: 'd' }), 'ignored');
  assert.equal((await harness.send({ type: 'updateQdr', qdr: 'h2' })).done, false);
  assert.equal((await harness.send({ type: 'updateKeepSetting', qdr: 'd', keepSetting: 'false' })).done, false);
  assert.deepEqual(harness.storage, before);
  assert.equal(harness.appliedUpdates.length, 0);
});

test('一回限りモードではルールを登録しない', async () => {
  const harness = createHarness();
  await harness.send({ type: 'updateKeepSetting', qdr: 'w', keepSetting: false });
  assert.equal(harness.appliedUpdates.at(-1).addRules.length, 0);
});

test('維持中の期間は /search だけに付け、既存の tbs は残す', async () => {
  const harness = createHarness();
  await harness.send({ type: 'updateQdr', qdr: 'w' });
  const rule = (id) => harness.appliedUpdates.at(-1).addRules.find((r) => r.id === id);
  const merge = rule(3);
  const merged = (url) => url.replace(
    new RegExp(merge.condition.regexFilter),
    merge.action.redirect.regexSubstitution.replace(/\\(\d)/g, '$$$1'),
  );
  assert.equal(merged('https://www.google.com/search?q=a&tbs=isz:l&hl=ja'), 'https://www.google.com/search?q=a&tbs=qdr:w,isz:l&hl=ja');
  assert.equal(merged('https://www.google.com/search?tbs=isz:l'), 'https://www.google.com/search?tbs=qdr:w,isz:l');
  assert.equal(merged('https://www.google.com/maps?tbs=lrf:1'), 'https://www.google.com/maps?tbs=lrf:1');

  const adds = (url) => new RegExp(rule(1).condition.regexFilter).test(url);
  assert.equal(adds('https://www.google.com/search?q=a'), true);
  assert.equal(adds('https://www.google.com/maps/search/a?hl=ja'), false);
  assert.equal(adds('https://www.google.com/travel/flights/search?q=a'), false);
});
