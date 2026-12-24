import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import puppeteer from 'puppeteer';
import { createSeededProfile, removeSeededProfile } from '../../scripts/chrome-profile-seed.mjs';

const TEST_FILE = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(TEST_FILE), '../..');
const EN_MESSAGES = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '_locales/en/messages.json'), 'utf8'));

test('維持変更・未知qdr・修飾クリック・再注入の契約を保つ', { timeout: 30_000 }, async (t) => {
  // Windows アカウントのロック防止（必須）: userDataDir 未指定だと新規プロファイルごとに空パスワード確認（LogonUser 失敗）が走るため、
  // シード済みの一時プロファイルを渡し、終了時に片付ける。理由は scripts/chrome-profile-seed.mjs を参照。
  const userDataDir = createSeededProfile('searchclock-test');
  const browser = await puppeteer.launch({
    headless: true,
    userDataDir,
    ...(process.env.PUPPETEER_EXECUTABLE_PATH
      ? { executablePath: process.env.PUPPETEER_EXECUTABLE_PATH }
      : { channel: 'chrome' }),
  });
  t.after(async () => { await browser.close(); removeSeededProfile(userDataDir); });
  const page = await browser.newPage();
  // 右側に列を置ける幅にして、検索結果列の右外へ置くサイド配置を検証する
  await page.setViewport({ width: 1400, height: 900 });
  await page.goto(`${pathToFileURL(TEST_FILE).href}?q=test&tbs=qdr:y`);
  await page.setContent('<div id="rcnt"><main id="center_col" style="position:relative;width:650px;margin-left:180px"><div id="first-result">result</div></main></div>');
  await page.evaluate((enMessages) => {
    window.__settingsMessages = [];
    const storageListeners = new Set();
    window.__storageListeners = storageListeners;
    const chromeApi = window.chrome ?? {};
    if (!window.chrome) {
      Object.defineProperty(window, 'chrome', { value: chromeApi });
    }
    Object.assign(chromeApi, {
      // ui-localizer.js が使う最小の i18n / storage.local / manifest（辞書は en）
      i18n: {
        getMessage: (key, subs) => {
          const entry = enMessages[key];
          if (!entry) return '';
          return entry.message.replace(/\$[A-Z]+\$/g, [].concat(subs ?? '')[0] ?? '');
        },
        getUILanguage: () => 'en',
      },
      runtime: {
        id: 'test',
        getManifest: () => ({ version: 'test' }),
        lastError: undefined,
        sendMessage: (msg, callback) => {
          window.__settingsMessages.push(msg);
          callback({ done: true });
        },
      },
      storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: {
          get: (defaults, callback) => callback({ ...defaults, qdr: 'y', keepSetting: false }),
          set: async () => {},
        },
        onChanged: {
          addListener: (listener) => storageListeners.add(listener),
          removeListener: (listener) => storageListeners.delete(listener),
        },
      },
    });
    const attachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function attachOpenShadow(init) {
      return attachShadow.call(this, { ...init, mode: 'open' });
    };
  }, EN_MESSAGES);

  await page.addScriptTag({ path: path.join(REPO_ROOT, 'src/shared/ui-localizer.js') });
  await page.addScriptTag({ path: path.join(REPO_ROOT, 'src/shared/presets.js') });
  await page.addScriptTag({ path: path.join(REPO_ROOT, 'src/content/content.js') });
  // 注入は Localizer.ready の後に非同期で行われる
  await page.waitForSelector('#searchclock-root');
  assert.equal(await page.evaluate(() => document.querySelectorAll('#searchclock-root').length), 1);

  // パネルは検索結果の外側（右）に置かれ、1件目の位置を動かさない
  const sideLayout = await page.evaluate(() => {
    const root = document.getElementById('searchclock-root');
    const center = document.getElementById('center_col');
    const first = document.getElementById('first-result');
    return {
      position: getComputedStyle(root).position,
      firstIsTop: center.firstElementChild === first,
      firstTop: first.getBoundingClientRect().top - center.getBoundingClientRect().top,
      rootLeftOfCenterRight: root.getBoundingClientRect().left >= center.getBoundingClientRect().right,
    };
  });
  assert.deepEqual(sideLayout, {
    position: 'absolute',
    firstIsTop: true,
    firstTop: 0,
    rootLeftOfCenterRight: true,
  });

  await page.evaluate(() => {
    const root = document.getElementById('searchclock-root');
    const keepInput = root.shadowRoot.getElementById('sc-keep-input');
    keepInput.checked = true;
    keepInput.dispatchEvent(new Event('change'));
    const next = document.createElement('main');
    next.id = 'center_col';
    next.style.cssText = 'position:relative;width:650px;margin-left:180px';
    next.appendChild(Object.assign(document.createElement('div'), { id: 'first-result', textContent: 'result' }));
    document.getElementById('center_col').replaceWith(next);
  });

  await page.waitForFunction(() => document.querySelectorAll('#searchclock-root').length === 1
    && document.querySelector('#center_col > #searchclock-root'));
  assert.equal(await page.evaluate(
    () => document.querySelectorAll('#center_col > #searchclock-root').length,
  ), 1);
  assert.deepEqual(await page.evaluate(() => window.__settingsMessages), [{
    type: 'updateKeepSetting',
    keepSetting: true,
    qdr: 'y',
  }]);

  const unknownQdrState = await page.evaluate(() => {
    history.replaceState(null, '', '?q=test&tbs=qdr:h');
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    const shadow = document.getElementById('searchclock-root').shadowRoot;
    return {
      status: shadow.getElementById('sc-status').textContent,
      active: shadow.getElementById('sc-panel').classList.contains('is-active'),
      keepDisabled: shadow.getElementById('sc-keep-input').disabled,
    };
  });
  assert.deepEqual(unknownQdrState, {
    status: 'Within 1 hour',
    active: true,
    keepDisabled: true,
  });
  await page.evaluate(() => {
    history.replaceState(null, '', '?q=test&tbs=qdr:y');
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });

  const modifiedClick = await page.evaluate(() => {
    window.__settingsMessages = [];
    const link = document.createElement('a');
    link.href = 'file:///search?q=test&tbs=qdr:d';
    link.textContent = '期間変更';
    document.body.appendChild(link);
    const event = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
      ctrlKey: true,
    });
    link.dispatchEvent(event);
    return { defaultPrevented: event.defaultPrevented, messages: window.__settingsMessages };
  });
  assert.equal(modifiedClick.defaultPrevented, false);
  assert.deepEqual(modifiedClick.messages, [{ type: 'updateQdr', qdr: '', keepSetting: false }]);

  await page.evaluate(() => {
    window.__settingsMessages = [];
    let shouldFail = true;
    chrome.runtime.sendMessage = (msg, callback) => {
      window.__settingsMessages.push(msg);
      if (shouldFail) {
        shouldFail = false;
        callback({ done: false, error: 'temporary failure' });
        return;
      }
      callback({ done: true });
    };
    const keepInput = document.getElementById('searchclock-root').shadowRoot.getElementById('sc-keep-input');
    keepInput.checked = true;
    keepInput.dispatchEvent(new Event('change'));
  });
  // 修飾クリックで別タブが開くと描画が止まるため、メッセージ完了はフレームに依存せず待つ。
  await page.waitForFunction(() => window.__settingsMessages.length === 2, { polling: 50, timeout: 5000 });
  const retryResult = await page.evaluate(() => window.__settingsMessages);
  assert.equal(retryResult.length, 2);
  assert.deepEqual(retryResult[0], { type: 'updateKeepSetting', keepSetting: true, qdr: 'y' });
  assert.deepEqual(retryResult[0], retryResult[1]);
  assert.equal(await page.evaluate(() => document.getElementById('searchclock-root')
    .shadowRoot.getElementById('sc-keep-input').checked), true);

  const rapidChangeMessages = await page.evaluate(() => {
    window.__settingsMessages = [];
    chrome.runtime.sendMessage = (msg, callback) => {
      window.__settingsMessages.push(msg);
      if (msg.type === 'updateKeepSetting') callback({ done: true });
    };
    const shadow = document.getElementById('searchclock-root').shadowRoot;
    const keepInput = shadow.getElementById('sc-keep-input');
    keepInput.disabled = false;
    keepInput.checked = true;
    keepInput.dispatchEvent(new Event('change'));
    const radio = [...shadow.querySelectorAll('input[name="qdr"]')]
      .find((input) => input.value === 'd');
    radio.checked = true;
    radio.dispatchEvent(new Event('change'));
    return window.__settingsMessages;
  });
  assert.deepEqual(rapidChangeMessages, [
    { type: 'updateKeepSetting', keepSetting: true, qdr: 'y' },
    { type: 'updateQdr', qdr: 'd' },
  ]);

  // Sonoyo が実ページと同じく #center_col の右外へ列を作ったら、その列の先頭へ積み、重ならない
  await page.evaluate(() => {
    const col = document.createElement('div');
    col.id = 'sonoyo-col';
    col.style.cssText = 'position:absolute;left:calc(100% + 28px);top:0;width:380px;';
    const sonoyo = document.createElement('div');
    sonoyo.id = 'sonoyo-root';
    sonoyo.style.cssText = 'display:block;width:100%;height:300px;';
    col.appendChild(sonoyo);
    document.getElementById('center_col').appendChild(col);
  });
  await page.waitForFunction(() => document.querySelector('#sonoyo-col > #searchclock-root:first-child'), { polling: 50, timeout: 5000 });
  assert.deepEqual(await page.evaluate(() => {
    const a = document.getElementById('searchclock-root').getBoundingClientRect();
    const b = document.getElementById('sonoyo-root').getBoundingClientRect();
    const overlap = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    return { count: document.querySelectorAll('#searchclock-root').length, overlap, below: b.top >= a.bottom };
  }), { count: 1, overlap: false, below: true });

  // Sonoyo の列が外れたら、検索結果列の右外へ戻る
  await page.evaluate(() => document.getElementById('sonoyo-col').remove());
  await page.waitForFunction(() => document.querySelector('#center_col > #searchclock-root'), { polling: 50, timeout: 5000 });

  // 右カラム (#rhs) が後から現れたら、そちらの先頭へ載せ替える
  await page.evaluate(() => {
    const rhs = document.createElement('div');
    rhs.id = 'rhs';
    document.getElementById('rcnt').appendChild(rhs);
  });
  await page.waitForFunction(() => document.querySelector('#rhs > #searchclock-root'), { polling: 50, timeout: 5000 });
  assert.equal(await page.evaluate(() => document.querySelectorAll('#searchclock-root').length), 1);

  // 右側に余白が無い幅では画面右下へ固定表示し、検索結果列にも1件目の上にも入らない
  // 修飾クリックで開いた別タブの裏に回ったままだと resize が届かないため、先に前面へ戻す
  await page.bringToFront();
  await page.setViewport({ width: 900, height: 900 });
  await page.waitForFunction(() => document.querySelector('body > #searchclock-root'), { polling: 50, timeout: 5000 });
  assert.deepEqual(await page.evaluate(() => ({
    count: document.querySelectorAll('#searchclock-root').length,
    position: getComputedStyle(document.getElementById('searchclock-root')).position,
    firstIsTop: document.getElementById('center_col').firstElementChild.id,
    coversFirst: (() => {
      const a = document.getElementById('searchclock-root').getBoundingClientRect();
      const b = document.getElementById('first-result').getBoundingClientRect();
      return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    })(),
  })), { count: 1, position: 'fixed', firstIsTop: 'first-result', coversFirst: false });

  // 固定表示のパネルは小さなボタンへ畳めて、フォーカスも移る
  const collapsed = await page.evaluate(() => {
    const shadow = document.getElementById('searchclock-root').shadowRoot;
    const read = () => ({
      panel: shadow.getElementById('sc-panel').hidden,
      pill: shadow.getElementById('sc-pill').hidden,
      focus: shadow.activeElement?.id,
    });
    shadow.getElementById('sc-collapse').click();
    const closed = read();
    shadow.getElementById('sc-pill').click();
    return { closed, opened: read() };
  });
  assert.deepEqual(collapsed, {
    closed: { panel: true, pill: false, focus: 'sc-pill' },
    opened: { panel: false, pill: true, focus: 'sc-collapse' },
  });

  // 状態を差し替えて読み直させ、パネルの表示を返す
  const showState = (query, settings) => page.evaluate(async (search, stored) => {
    chrome.storage.sync.get = (defaults, callback) => callback({ ...defaults, ...stored });
    history.replaceState(null, '', search);
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const shadow = document.getElementById('searchclock-root').shadowRoot;
    return {
      status: shadow.getElementById('sc-status').textContent,
      checked: [...shadow.querySelectorAll('input[name="qdr"]')].filter((r) => r.checked).map((r) => r.value),
      note: shadow.getElementById('sc-note').textContent,
      keep: shadow.getElementById('sc-keep-input').checked,
      keepDisabled: shadow.getElementById('sc-keep-input').disabled,
    };
  }, query, settings);
  const CUSTOM = '?q=test&tbs=cdr:1,cd_min:1/1/2020,cd_max:12/31/2020,sbd:1&start=20';
  const once = { qdr: 'y', keepSetting: false };

  // Google の「期間を指定」は期間なしと表示せず、「オフ」も選択済みにしない
  assert.deepEqual(await showState(CUSTOM, once), {
    status: 'Custom range: 1/1/2020 – 12/31/2020', checked: [], note: 'Choose a period to keep it', keep: false, keepDisabled: true,
  });
  assert.deepEqual(await showState('?q=test', once), {
    status: 'No period set', checked: [''], note: 'Choose a period to keep it', keep: false, keepDisabled: true,
  });
  // 維持中の保存値がページの期間と違うときは、次の検索に効く期間を示す
  assert.deepEqual(await showState('?q=test&tbs=qdr:y', { qdr: 'm', keepSetting: true }), {
    status: 'Within 1 year', checked: ['y'], note: 'Next search: Within 1 month', keep: true, keepDisabled: false,
  });
  assert.equal((await showState('?q=test&tbs=qdr:m', { qdr: 'm', keepSetting: true })).note, '');

  // 維持の解除を保存できないときは、遷移せずに失敗を示して元の表示へ戻す
  const offFailure = await page.evaluate(async () => {
    window.__settingsMessages = [];
    chrome.runtime.sendMessage = (msg, callback) => {
      window.__settingsMessages.push(msg);
      callback({ done: false, error: 'failure' });
    };
    const shadow = document.getElementById('searchclock-root').shadowRoot;
    shadow.querySelector('input[name="qdr"][value=""]').click();
    const pending = { status: shadow.getElementById('sc-status').textContent, busy: shadow.getElementById('sc-presets').getAttribute('aria-busy') };
    await new Promise((resolve) => setTimeout(resolve, 300));
    return {
      pending,
      messages: window.__settingsMessages,
      search: location.search,
      status: shadow.getElementById('sc-status').textContent,
      busy: shadow.getElementById('sc-presets').getAttribute('aria-busy'),
      note: shadow.getElementById('sc-note').textContent,
    };
  });
  const offMessage = { type: 'updateQdr', qdr: '', keepSetting: false };
  assert.deepEqual(offFailure, {
    pending: { status: 'Switching to: No period set…', busy: 'true' },
    messages: [offMessage, offMessage],
    search: '?q=test&tbs=qdr:m',
    status: 'Within 1 month',
    busy: null,
    note: EN_MESSAGES.noteSaveFailed.message,
  });

  // 差し込み先が変わってパネルを作り直しても、失敗の表示を残す
  const viewport = page.viewport();
  const otherViewport = { ...viewport, width: 1400 };
  assert.ok(viewport.width < 1100);
  const markPanel = () => page.evaluate(() => { window.__oldPanel = document.getElementById('searchclock-root'); });
  const waitForNewPanel = (parent) => page.waitForFunction((selector) => {
    const root = document.querySelector(selector + ' > #searchclock-root');
    return root && root !== window.__oldPanel;
  }, { polling: 50, timeout: 5000 }, parent);
  const addSonoyo = () => page.evaluate(() => {
    document.getElementById('rcnt').appendChild(Object.assign(document.createElement('div'), { id: 'sonoyo-col' }));
  });
  for (const [parent, change] of [
    ['#rhs', () => page.setViewport(otherViewport)],
    ['#sonoyo-col', addSonoyo],
    // Sonoyo の列は、パネルを載せたまま消える
    ['#rhs', () => page.evaluate(() => document.getElementById('sonoyo-col').remove())],
    ['body', () => page.setViewport(viewport)],
  ]) {
    await markPanel();
    await change();
    await waitForNewPanel(parent);
    await page.waitForFunction((text) => (
      document.getElementById('searchclock-root').shadowRoot.getElementById('sc-note').textContent === text
    ), { polling: 50, timeout: 5000 }, EN_MESSAGES.noteSaveFailed.message);
  }

  // 時間切れの後に保存できたら、失敗の表示を消す
  assert.deepEqual(await page.evaluate(() => {
    for (const listener of window.__storageListeners) listener({ qdr: { newValue: '' }, keepSetting: { newValue: false } }, 'sync');
    const shadow = document.getElementById('searchclock-root').shadowRoot;
    return { note: shadow.getElementById('sc-note').textContent, keep: shadow.getElementById('sc-keep-input').checked };
  }), { note: '', keep: false });

  // 折りたたみ中のボタンにも、次の検索に効く期間を示す
  await showState('?q=test&tbs=qdr:y', { qdr: 'm', keepSetting: true });
  const pillText = () => page.evaluate(() => document.getElementById('searchclock-root').shadowRoot.getElementById('sc-pill').textContent);
  assert.equal(await pillText(), 'Within 1 year · Next search: Within 1 month');
  await showState('?q=test&tbs=qdr:m', { qdr: 'm', keepSetting: true });
  assert.equal(await pillText(), 'Within 1 month · Kept');

  // 応答を保留し、切り替え中の操作を確かめる
  const holdMessages = () => page.evaluate(() => {
    window.__settingsMessages = [];
    window.__replies = [];
    chrome.runtime.sendMessage = (msg, callback) => {
      window.__settingsMessages.push(msg);
      window.__replies.push(callback);
    };
  });
  const pick = (value) => page.evaluate((v) => {
    document.getElementById('searchclock-root').shadowRoot.querySelector('input[name="qdr"][value="' + v + '"]').click();
  }, value);

  // 切り替え中に維持を ON にしたら、切り替え先の期間を保存する
  await showState('?q=test&tbs=qdr:y', once);
  await holdMessages();
  await pick('w');
  assert.deepEqual(await page.evaluate(() => {
    document.getElementById('searchclock-root').shadowRoot.getElementById('sc-keep-input').click();
    return window.__settingsMessages;
  }), [{ type: 'updateQdr', qdr: 'w' }, { type: 'updateKeepSetting', keepSetting: true, qdr: 'w' }]);

  // 切り替え中に画面幅が変わってパネルを作り直しても、切り替え中の表示と、その後の失敗を示す
  await showState('?q=test&tbs=qdr:m', { qdr: 'm', keepSetting: true });
  await holdMessages();
  await pick('');
  await markPanel();
  await page.setViewport(otherViewport);
  await waitForNewPanel('#rhs');
  await page.waitForFunction(() => (
    document.getElementById('searchclock-root').shadowRoot.getElementById('sc-status').textContent === 'Switching to: No period set…'
  ), { timeout: 2000 });
  await page.evaluate(() => {
    chrome.runtime.sendMessage = (msg, callback) => callback({ done: false, error: 'failure' });
    window.__replies[0]({ done: false, error: 'failure' });
  });
  await page.waitForFunction((text) => (
    document.getElementById('searchclock-root').shadowRoot.getElementById('sc-note').textContent === text
  ), { timeout: 5000 }, EN_MESSAGES.noteSaveFailed.message);
  await markPanel();
  await page.setViewport(viewport);
  await waitForNewPanel('body');

  // 続けて選び直したら、先の選択の失敗は再送も表示もしない
  await showState('?q=test&tbs=qdr:m', { qdr: 'm', keepSetting: true });
  await holdMessages();
  await pick('');
  await pick('w');
  assert.deepEqual(await page.evaluate(async () => {
    window.__replies[0]({ done: false, error: 'failure' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const shadow = document.getElementById('searchclock-root').shadowRoot;
    return { messages: window.__settingsMessages, status: shadow.getElementById('sc-status').textContent, note: shadow.getElementById('sc-note').textContent, search: location.search };
  }), {
    // 保存前だった維持の解除は、後の選択に引き継ぐ
    messages: [offMessage, { type: 'updateKeepSetting', keepSetting: false, qdr: 'w' }],
    status: 'Switching to: Within 1 week…',
    note: '',
    search: '?q=test&tbs=qdr:m',
  });

  // 維持スイッチを続けて切り替えたら、先の失敗は表示せず最後の状態にする
  await showState('?q=test&tbs=qdr:m', { qdr: 'm', keepSetting: false });
  await holdMessages();
  assert.deepEqual(await page.evaluate(async () => {
    const shadow = document.getElementById('searchclock-root').shadowRoot;
    const keepInput = shadow.getElementById('sc-keep-input');
    keepInput.click();
    window.__replies[0]({ done: false, error: 'failure' });
    keepInput.click();
    window.__replies[1]({ done: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { sent: window.__settingsMessages.length, checked: keepInput.checked, note: shadow.getElementById('sc-note').textContent };
  }), { sent: 2, checked: false, note: '' });

  // Google 側のリンク: 期間（cdr を含む）が変わるときだけ維持を解除する
  const clickLink = (search, init) => page.evaluate(async (query, eventInit) => {
    window.__settingsMessages = [];
    chrome.runtime.sendMessage = (msg, callback) => {
      window.__settingsMessages.push(msg);
      callback({ done: false, error: 'failure' });
    };
    const stop = (e) => e.preventDefault();
    document.addEventListener('click', stop);
    const link = document.createElement('a');
    link.href = query;
    document.body.appendChild(link);
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...eventInit }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    link.remove();
    document.removeEventListener('click', stop);
    return { messages: window.__settingsMessages, search: location.search, note: document.getElementById('searchclock-root').shadowRoot.getElementById('sc-note').textContent };
  }, search, init);
  await showState(CUSTOM, { qdr: 'm', keepSetting: true });
  assert.deepEqual((await clickLink('file:///search?q=test&start=40&tbs=cdr:1,cd_min:1/1/2020,cd_max:12/31/2020,sbd:1', { ctrlKey: true })).messages, []);
  assert.deepEqual((await clickLink('file:///search?q=test&tbs=qdr:d', { ctrlKey: true })).messages, [offMessage, offMessage]);
  // 期間なしへ戻すリンクで維持を解除できないときは、遷移せずに失敗を示す
  assert.deepEqual(await clickLink('file:///search?q=test'), {
    messages: [offMessage, offMessage], search: CUSTOM, note: EN_MESSAGES.noteSaveFailed.message,
  });

  // 維持スイッチの保存に失敗したら、保存値の表示へ戻して失敗を示す
  await showState('?q=test&tbs=qdr:m', { qdr: 'm', keepSetting: false });
  assert.deepEqual(await page.evaluate(async () => {
    const shadow = document.getElementById('searchclock-root').shadowRoot;
    const keepInput = shadow.getElementById('sc-keep-input');
    keepInput.click();
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { checked: keepInput.checked, note: shadow.getElementById('sc-note').textContent };
  }), { checked: false, note: EN_MESSAGES.noteSaveFailed.message });

  // 矢印キーは移動だけで、Enter で確定する。期間指定とページ番号は置き換え、並び順は残す
  await showState(CUSTOM, once);
  await page.evaluate(() => {
    window.__settingsMessages = [];
    document.getElementById('searchclock-root').shadowRoot.querySelector('input[name="qdr"][value="d3"]').focus();
  });
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  assert.deepEqual(await page.evaluate(() => {
    const active = document.getElementById('searchclock-root').shadowRoot.activeElement;
    return { value: active.value, checked: active.checked, messages: window.__settingsMessages.length };
  }), { value: 'm', checked: false, messages: 0 });
  // 保存に失敗しても、選んだ期間での検索は続ける
  await Promise.all([page.waitForNavigation(), page.keyboard.press('Enter')]);
  assert.equal(new URL(page.url()).search, '?q=test&tbs=qdr:m,sbd:1');
});
