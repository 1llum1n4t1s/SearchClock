// SearchClock — Google検索ページに設定パネルを埋め込み
// Shadow DOMでスタイルを完全に分離、Googleのライト/ダークテーマに自動対応
// PRESETS / QDR_LABEL_KEYS / VALID_QDR_VALUES / DEFAULT_SETTINGS /
// TBS_PARAM_KEY / QDR_PREFIX / extractQdrFromTbs / nonPeriodSegments / extractCustomRange /
// periodKey / isSameSearchContext は
// src/shared/presets.js から注入される
// （同一 content_scripts 内で共有、manifest.json の js 配列で先に読み込まれる）

function isDarkTheme() {
  const bg = window.getComputedStyle(document.body).backgroundColor;
  // rgb()/rgba()・カンマ/空白区切りの両形式を許容（ブラウザの serialization 揺れで
  // rgba(32, 33, 36, 1) 等が返るとダーク背景でもライト判定になる取りこぼし対策）
  const match = bg.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)/);
  if (!match) return false;
  // 完全透明は背景色不明のためライト扱い（rgba(0,0,0,0) を「黒」と誤検出しない）
  if (match[4] !== undefined && parseFloat(match[4]) === 0) return false;
  return (parseInt(match[1]) + parseInt(match[2]) + parseInt(match[3])) / 3 < 128;
}

// 表示言語に合う書体へ切り替える。パネルの既定書体は和文向け（Noto Sans JP 等）なので、
// 中国語・韓国語の文言が和文フォントの字形で描かれないよう、言語ごとの書体を CSS 変数で与える。
// 該当しない言語（ja・欧州言語）は CSS 側の既定値のまま。lang 属性も表示言語へ合わせて字形選択を正す。
const UI_FONT_STACKS = {
  'zh-CN': '"PingFang SC", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif',
  'zh-TW': '"PingFang TC", "Microsoft JhengHei UI", "Segoe UI", system-ui, sans-serif',
  ko: '"Apple SD Gothic Neo", "Malgun Gothic", "Segoe UI", system-ui, sans-serif',
};

function applyUiLanguage(root, shadow) {
  let lang = '';
  try {
    lang = chrome.i18n.getUILanguage() || '';
  } catch {
    // 取得できない場合は既定の書体のまま
  }
  if (lang) root.lang = lang;
  const stack = UI_FONT_STACKS[lang];
  if (stack) {
    // placeRoot が root の inline style を作り直すため、書体はインライン style ではなくシャドウ内の :host に置く
    shadow.appendChild(Object.assign(document.createElement('style'), {
      textContent: `:host { --sc-sans: ${stack}; }`,
    }));
  }
}

function qdrToLabel(qdr) {
  if (!qdr) return Localizer.t('statusNone', undefined, 'No period set');
  const key = QDR_LABEL_KEYS[qdr];
  if (key) return Localizer.t(key, undefined, qdr);
  return Localizer.t('statusGoogleSpecified', `${QDR_PREFIX}${qdr}`, `${QDR_PREFIX}${qdr}`);
}

// URL の tbs から表示用 qdr を抽出。プリセット外のGoogle標準値も実状態として保持する。
// qdr が存在しない場合だけ '' を返し、保存可否は VALID_QDR_VALUES で別に判定する。
function urlQdr(url) {
  return extractQdrFromTbs(url.searchParams.get(TBS_PARAM_KEY)) || '';
}

// ページの絞り込み状態の表示文言。qdr が無くても Google の「期間を指定」（cdr）なら期間として示す
function periodToLabel(qdr, customRange) {
  if (qdr || !customRange) return qdrToLabel(qdr);
  const { min, max } = customRange;
  if (!min && !max) return Localizer.t('statusCustomPeriod', undefined, 'Custom range');
  const range = `${min} – ${max}`.trim();
  return Localizer.t('statusCustomRange', range, `Custom range: ${range}`);
}

function urlCustomRange(url) {
  return extractCustomRange(url.searchParams.get(TBS_PARAM_KEY));
}

// 期間を選んだときの遷移先。期間以外の tbs セグメントは保持し、前の期間でのページ番号は引き継がない。
// URLSearchParams はコロンを %3A にエンコードするため、tbs だけは手動で連結する。
// hash を付けたまま連結すると tbs が fragment 扱いになるので、先に外して最後に戻す。
function buildPeriodUrl(href, qdr) {
  const url = new URL(href);
  const segments = nonPeriodSegments(url.searchParams.get(TBS_PARAM_KEY));
  if (qdr) segments.unshift(`${QDR_PREFIX}${qdr}`);
  const hash = url.hash;
  url.hash = '';
  url.searchParams.delete(TBS_PARAM_KEY);
  url.searchParams.delete('start');
  const base = url.toString();
  if (segments.length === 0) return base + hash;
  return `${base}${base.includes('?') ? '&' : '?'}${TBS_PARAM_KEY}=${segments.join(',')}${hash}`;
}

// SW へ qdr 更新を送ってからナビゲーション。
// SW タイムアウト・起動失敗等でコールバック未到達でもページがフリーズしないよう、
// 強制遷移するフォールバックを持つ。二重ナビゲーションを防ぐため settled フラグで一度きり。
//
// disableKeep=true は「オフ」の選択と、後勝ち（Google 検索ツールで期間変更）で使う。README / ストア掲載文の
// 「Google 検索ツールで期間を変更すると拡張機能は自動オフ」を満たすため keepSetting も落とす。
// storage 書き込みは SW 側で qdr と同一 set にまとめる：ここで直接 storage.set すると
// 遷移でページが破棄され書き込みが取りこぼされうるため、応答を待てる SW 経由にする。
//
// onFail を渡すと、保存できなかったときは遷移せずに onFail を呼ぶ（維持の解除専用）。
// 維持用のルールが残ったまま遷移すると、外したはずの期間が付け直されるため。
const NAV_FALLBACK_MS = 3000;
// 遷移が中断された（読み込み中止など）ときに「切り替え中」の表示を戻すまでの時間
const PENDING_RESET_MS = 10000;
const MESSAGE_RETRY_MS = 100;
let lastMessageId = 0;
let unsettledMessage = null; // 最後に送り、まだ成否が決まっていない変更
// 保存待ちの遷移を取り消す。後から選んだ期間を、先の応答やタイムアウトで上書きしないため
let cancelNavigation = () => {};
// 差し込み先が変わってパネルを作り直しても引き継ぐ表示。送信の結果は常に今のパネルへ示す
let saveFailed = false;
let carriedQdr = null; // 作り直す前に切り替え中だった期間（無ければ null）
let refreshPanel = () => {}; // 今のパネルで保存値を読み直して表示する
let showReleaseFailure = () => {}; // 今のパネルに、維持を解除できなかったことを示す

function sendSettingsMessage(msg, retries = 1) {
  // 維持の切り替えが保存される前に期間を選んだら、切り替えも一緒に送る（先の送信は再送しないため）
  if (msg.keepSetting === undefined && unsettledMessage?.keepSetting !== undefined) {
    msg = { type: 'updateKeepSetting', keepSetting: unsettledMessage.keepSetting, qdr: msg.qdr };
  }
  const messageId = ++lastMessageId;
  unsettledMessage = msg;
  return new Promise((resolvePromise, rejectPromise) => {
    let attempts = 0;
    const settled = () => { if (messageId === lastMessageId) unsettledMessage = null; };
    const resolve = () => { settled(); resolvePromise(); };
    const reject = (err) => {
      settled();
      rejectPromise(Object.assign(err, { superseded: messageId !== lastMessageId }));
    };
    const send = () => {
      attempts++;
      try {
        chrome.runtime.sendMessage(msg, (response) => {
          const runtimeError = chrome.runtime.lastError;
          if (!runtimeError && response?.done) {
            resolve();
            return;
          }
          // 後から別の変更を送っていたら、古い値で上書きしないよう再送しない
          if (attempts <= retries && messageId === lastMessageId) {
            setTimeout(() => {
              if (messageId === lastMessageId) send();
              else reject(new Error('superseded by a newer change'));
            }, MESSAGE_RETRY_MS);
            return;
          }
          reject(new Error(response?.error || runtimeError?.message || 'settings update failed'));
        });
      } catch (err) {
        // 拡張機能の更新後に残った古いページでは sendMessage 自体が例外を投げる
        reject(err);
      }
    };
    send();
  });
}

function sendQdrAndNavigate(qdr, dest, disableKeep, onFail) {
  cancelNavigation();
  let settled = false;
  const settle = (action) => {
    if (settled) return;
    settled = true;
    clearTimeout(fallback);
    action();
  };
  const go = () => { window.location.href = dest; };
  // 拡張機能の更新後に残った古いページでは何度試しても保存できないため、遷移して新しいパネルに替える
  const fail = chrome.runtime?.id ? (onFail ?? go) : go;
  const fallback = setTimeout(() => settle(fail), NAV_FALLBACK_MS);
  cancelNavigation = () => settle(() => {});
  const msg = { type: 'updateQdr', qdr };
  if (disableKeep) msg.keepSetting = false;
  sendSettingsMessage(msg)
    .then(() => settle(go))
    .catch((err) => {
      // 期間は遷移先の URL 自体に含まれるため、保存に失敗しても今回の絞り込みは続ける。
      // 維持中の保存値とのずれは、遷移後のパネルが「次の検索」の期間として示す。
      console.warn('[SearchClock] 設定更新エラー:', err?.message ?? err);
      settle(fail);
    });
}

function readStoredSettings() {
  return new Promise((resolve, reject) => {
    chrome.storage.sync.get(DEFAULT_SETTINGS, (items) => {
      if (items) resolve(items);
      else reject(new Error(chrome.runtime.lastError?.message || 'storage read failed'));
    });
  });
}

// 固定表示のパネルを畳んだかどうか（この端末だけの表示設定）
const PANEL_COLLAPSED_KEY = 'panelCollapsed';
let panelCollapsed = false;

async function loadPanelCollapsed() {
  try {
    const items = await chrome.storage.local.get({ [PANEL_COLLAPSED_KEY]: false });
    panelCollapsed = items[PANEL_COLLAPSED_KEY] === true;
  } catch (err) {
    console.warn('[SearchClock] 表示設定の読み込み失敗:', err?.message ?? err);
  }
}

async function savePanelCollapsed() {
  try {
    await chrome.storage.local.set({ [PANEL_COLLAPSED_KEY]: panelCollapsed });
  } catch (err) {
    console.warn('[SearchClock] 表示設定の保存失敗:', err?.message ?? err);
  }
}

// Google が将来 #center_col を改名・廃止しても無音で全停止しないよう、複数候補を順に試す。
// 先頭ほど現在の Google 検索 UI の主要構造に近い。すべて見つからなければ警告して退出。
function findInjectionTarget() {
  return (
    document.getElementById('center_col') ||
    document.querySelector('#rcnt main') ||
    document.querySelector('main[role="main"]') ||
    document.querySelector('#rcnt') ||
    null
  );
}

// ─── サイド配置 ──────────────────────────────────────────
// パネルは document_idle で遅れて現れるため、検索結果の上へ差し込むと結果が下へずれ、
// 1件目をクリックしようとした瞬間にパネルを押してしまう。検索結果の列の外（サイド）へ置き、
// 結果のレイアウトを一切動かさないことを最優先にする。
// 差し込み先は Sonoyo の列 → Google の右カラム (#rhs) → 検索結果列の右側へ絶対配置 → 画面右下に固定、の順。
const PANEL_WIDTH = 380;
const SIDE_GAP = 28;
const SIDE_MARGIN_RIGHT = 14;
// これより狭い画面では右側に列を作る余白が無いため、固定表示に倒す
const FLOAT_MIN_VIEWPORT = 1100;

// 同じ作者の Sonoyo 拡張は #center_col の右外 (left: 100% + 28px, top: 0) か #rhs の先頭に
// 自前の列 #sonoyo-col を作る。SearchClock の side 配置と完全に同じ座標になり重なるため、
// その列があるときは列の先頭へ通常フローで載せ、縦に積んで共存させる。
const SONOYO_COLUMN_ID = 'sonoyo-col';

function findSlot() {
  if (window.innerWidth < FLOAT_MIN_VIEWPORT) return { mode: 'float' };
  const sonoyoCol = document.getElementById(SONOYO_COLUMN_ID);
  if (sonoyoCol) return { mode: 'sonoyo', el: sonoyoCol };
  const rhs = document.getElementById('rhs');
  if (rhs && window.getComputedStyle(rhs).display !== 'none') return { mode: 'rhs', el: rhs };
  const center = document.getElementById('center_col');
  if (center) {
    const box = center.getBoundingClientRect();
    const css = window.getComputedStyle(center);
    const room = Math.floor(document.documentElement.clientWidth - box.right - SIDE_GAP - SIDE_MARGIN_RIGHT);
    // 絶対配置の基準にするため position が static でないこと、はみ出しを切られないため
    // overflow-x が visible であることを確認する（満たさなければ固定表示へ）
    if (box.width > 0 && room >= PANEL_WIDTH && css.position !== 'static' && css.overflowX === 'visible') {
      return { mode: 'side', el: center };
    }
  }
  return { mode: 'float' };
}

// host 要素へのインライン style は Shadow DOM 内の :host より優先されるため、配置はここで決める
function placeRoot(root, slot) {
  if (slot.mode === 'sonoyo' || slot.mode === 'rhs') {
    root.style.cssText = `display:block;width:${PANEL_WIDTH}px;max-width:100%;margin:0 0 16px;`;
    slot.el.prepend(root);
  } else if (slot.mode === 'side') {
    // Google の grid / flex に新しい要素を割り当てず、検索結果列を基準に右外へ絶対配置する
    root.style.cssText = `display:block;position:absolute;left:calc(100% + ${SIDE_GAP}px);top:0;` +
      `width:${PANEL_WIDTH}px;margin:0;z-index:2;`;
    slot.el.appendChild(root);
  } else {
    // 狭い画面では検索結果の列と横方向に重なり得る。遅れて現れたパネルが1件目の上に
    // 被らないよう、上端ではなく画面右下へ固定する（Sonoyo の浮遊表示は右上なので重ならない）。
    root.style.cssText = `display:block;position:fixed;right:${SIDE_MARGIN_RIGHT}px;bottom:${SIDE_MARGIN_RIGHT}px;` +
      `width:${PANEL_WIDTH}px;max-width:calc(100vw - 28px);margin:0;z-index:2147483000;`;
    document.body.appendChild(root);
  }
}

// document_idle 時点で注入先が無いのは「遅延レンダリング中」か「画像検索など注入先を持たない
// 別レイアウトの /search ページ」。前者に備えて一定時間だけ出現を監視し、見つかり次第注入する。
// 期限まで現れなければ後者と判断して console.info で記録して退出する
// （console.warn 以上は chrome://extensions のエラー一覧に収集されノイズになるため info に留める。
//  DOM 変更の調査時はページの DevTools コンソールで info レベルを表示すれば確認できる）。
const INJECTION_TARGET_WAIT_MS = 10000;
let injectionWait = null;

function waitForInjectionTarget() {
  if (document.getElementById('searchclock-root') || injectionWait) return;
  if (findInjectionTarget()) {
    initSearchClock();
    return;
  }

  const stopWaiting = () => {
    if (!injectionWait) return;
    injectionWait.observer.disconnect();
    clearTimeout(injectionWait.timer);
    injectionWait = null;
  };
  const observer = new MutationObserver(() => {
    if (!findInjectionTarget()) return;
    stopWaiting();
    if (!document.getElementById('searchclock-root')) {
      initSearchClock();
    }
  });
  const timer = setTimeout(() => {
    stopWaiting();
    console.info('[SearchClock] 注入先 (#center_col / fallback) が見つかりません。別レイアウトの検索ページか、Google の DOM 変更の可能性があります。');
  }, INJECTION_TARGET_WAIT_MS);
  injectionWait = { observer, timer };
  observer.observe(document.documentElement, { childList: true, subtree: true });
}

function initSearchClock() {
  const injectionTarget = findInjectionTarget();
  if (!injectionTarget) {
    waitForInjectionTarget();
    return;
  }

  // 現在URL: 通常ナビゲーションでは content script ごと作り直されるが、
  // bfcache 復元時は同一インスタンスが再利用されるため pageshow で更新可能なよう let
  let cachedCurrentUrl = new URL(window.location.href);
  // このページの実際の絞り込み状態（tbsパラメータが真実）
  let currentQdr = urlQdr(cachedCurrentUrl);
  let customRange = urlCustomRange(cachedCurrentUrl);

  const root = document.createElement('div');
  root.id = 'searchclock-root';
  const shadow = root.attachShadow({ mode: 'closed' });

  shadow.appendChild(Object.assign(document.createElement('style'), {
    textContent: getStyles(isDarkTheme()),
  }));

  applyUiLanguage(root, shadow);

  const panel = buildPanel();
  shadow.appendChild(panel);
  const pill = buildPill();
  shadow.appendChild(pill);

  // updateUI が触る要素を一度だけ解決してキャッシュ（毎回 getElementById する 7 回分を排除）
  const refs = {
    status: shadow.getElementById('sc-status'),
    panel: shadow.getElementById('sc-panel'),
    presets: shadow.getElementById('sc-presets'),
    keepInput: shadow.getElementById('sc-keep-input'),
    keepWrap: shadow.getElementById('sc-keep'),
    modeChip: shadow.getElementById('sc-mode-chip'),
    note: shadow.getElementById('sc-note'),
    collapse: shadow.getElementById('sc-collapse'),
    pill,
    pillLabel: shadow.getElementById('sc-pill-label'),
    radios: shadow.querySelectorAll('input[name="qdr"]'),
  };

  // 初期状態を反映（URLベースの期間 + storage の維持設定）
  // NOTE: 旧版ではここで keepSetting=OFF 時に storage.qdr を強制クリアしていたが、
  // 複数タブで同じ Google を開いている時に「タブ A の OFF 時クリアがタブ B (ON モード) の
  // DNR ルールを破壊する」問題があったため廃止。background は keepSetting=false の間は
  // ルールを作らないので storage.qdr に残値があっても無害。
  let settings = { ...DEFAULT_SETTINGS };
  let pendingTimer = null; // 期間の切り替え中だけ非 null
  let pendingQdr = '';     // 切り替え先の期間（pendingTimer が非 null の間だけ有効）

  const render = () => {
    if (pendingTimer !== null) return; // 遷移待ちの表示を保存完了の通知で上書きしない
    updateUI(refs, { qdr: currentQdr, customRange, settings, saveFailed });
  };
  const reloadSettings = async () => {
    try {
      settings = await readStoredSettings();
    } catch (err) {
      console.warn('[SearchClock] 設定の読み込み失敗:', err?.message ?? err);
    }
    render();
  };
  refreshPanel = reloadSettings;
  const endPending = () => {
    clearTimeout(pendingTimer);
    pendingTimer = null;
    refs.presets.removeAttribute('aria-busy');
  };
  const beginPending = (qdr) => {
    endPending();
    carriedQdr = null;
    saveFailed = false;
    render();
    for (const radio of refs.radios) radio.checked = radio.value === qdr;
    const label = qdrToLabel(qdr);
    refs.status.textContent = Localizer.t('statusSwitching', label, `Switching to: ${label}`);
    refs.presets.setAttribute('aria-busy', 'true');
    pendingQdr = qdr;
    pendingTimer = setTimeout(() => {
      endPending();
      render();
    }, NAV_FALLBACK_MS + PENDING_RESET_MS);
  };
  // 維持を解除できなかったとき。遷移すると外した期間が付け直されるため、ページに留まって示す
  showReleaseFailure = () => {
    unsettledMessage = null; // 失敗を示した後の選択へは引き継がない
    carriedQdr = null;
    endPending();
    saveFailed = true;
    refreshPanel();
  };
  // 検索のたびに初期表示が読み上げられないよう、最初の反映が済んでからライブ領域にする
  reloadSettings().then(() => {
    if (carriedQdr !== null && !cleaned) {
      const failed = saveFailed; // beginPending は新しい操作として失敗表示を消すため、戻す
      beginPending(carriedQdr);
      saveFailed = failed;
    }
    refs.status.setAttribute('role', 'status');
    refs.note.setAttribute('role', 'status');
  });

  // プリセット選択 → background.jsのルール更新完了を待ってからナビゲーション
  for (const radio of refs.radios) {
    radio.addEventListener('change', () => {
      const qdr = radio.value;
      const dest = buildPeriodUrl(window.location.href, qdr);
      beginPending(qdr);
      if (qdr) {
        sendQdrAndNavigate(qdr, dest);
        return;
      }
      // 「オフ」は維持も解除する。維持だけ残すと、期間が無いのに「維持中」と表示される
      sendQdrAndNavigate('', dest, true, settings.keepSetting ? () => showReleaseFailure() : undefined);
    });
  }

  // ラジオの既定動作では矢印キーを押すたびに選択が変わって検索が走る。
  // 矢印キーは移動だけにし、Space（既定動作）か Enter で確定する。
  const ARROW_STEP = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
  shadow.getElementById('sc-presets').addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const radios = [...refs.radios];
    const index = radios.indexOf(e.target);
    if (index < 0) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      radios[index].click();
    } else if (ARROW_STEP[e.key]) {
      e.preventDefault();
      radios[(index + ARROW_STEP[e.key] + radios.length) % radios.length].focus();
    }
  });

  // 「期間を維持」switch のトグル
  // OFF→ON 切替時は、今このページで適用されている qdr (URL の tbs 由来) を新しい維持値として保存。
  // 期間の切り替え中は、画面に示している切り替え先を保存する。
  // 「1年で絞り込み中に維持を ON にしたら 1年が引き継がれる」直感に合わせた挙動。
  // ON→OFF 切替時は keepSetting だけ変える（storage.qdr は次の updateQdr メッセージまで残るが、
  // background が keepSetting=false の間は DNR ルールを作らないので無害）。
  // switch は離散的な change だけを発火するため、その場で保存を開始する。
  // タイマーへ遅延すると、直後のチップ選択やページ破棄でユーザーの変更が失われる。
  refs.keepInput.addEventListener('change', async () => {
    const next = !!refs.keepInput.checked;
    const qdr = pendingTimer !== null ? pendingQdr : currentQdr;
    // updateUI で disabled にしているが、キーボード操作や race を念のため二重防御。
    // プリセット外 qdr は表示だけ行い、DNR へ保存できない値での維持 ON は拒否する。
    if (next && (!qdr || !VALID_QDR_VALUES.has(qdr))) {
      refs.keepInput.checked = false;
      return;
    }
    const updates = { type: 'updateKeepSetting', keepSetting: next };
    if (next) updates.qdr = qdr;
    saveFailed = false;
    try {
      await sendSettingsMessage(updates);
      // onChanged の到着順に依存しないよう、保存できた値をここで反映する
      settings = { ...settings, keepSetting: next, ...(next ? { qdr: updates.qdr } : {}) };
      saveFailed = false;
      render();
    } catch (err) {
      if (err.superseded) return; // 後から送った変更の結果で表示する
      console.warn('[SearchClock] keepSetting 保存失敗:', err?.message ?? err);
      // 保存だけ成功してルール適用に失敗した場合もあるため、保存値を読み直して表示へ反映する
      saveFailed = true;
      await refreshPanel();
    }
  });

  // 外部からの変更を監視
  //   - ページの期間は URL が正本なので変えない
  //   - 維持中の保存値がページの期間と違えば「次の検索」の期間として示す
  const storageListener = (changes, area) => {
    if (area !== 'sync') return;
    if (!changes.keepSetting && !changes.qdr) return;
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (changes[key]) settings = { ...settings, [key]: changes[key].newValue ?? DEFAULT_SETTINGS[key] };
    }
    saveFailed = false; // 時間切れの後に保存できた場合も、失敗の表示を残さない
    render();
  };
  chrome.storage.onChanged.addListener(storageListener);

  // Google検索ツールの期間フィルター変更を検出 → 拡張機能をオフ（後勝ち）
  // tbs 全体ではなく期間（qdr / cdr）だけを比較することで、画像サイズ等の
  // 期間外 tbs 変更（"isz:l,qdr:y" 等）での誤発動を防ぐ。
  let currentPeriodKey = periodKey(cachedCurrentUrl.searchParams.get(TBS_PARAM_KEY));

  const clickHandler = (e) => {
    const link = e.target.closest('a');
    if (!link || !link.href) return;
    // 文字列レベルの早期リターンで URL パースコストを削減
    // /search 含まないリンクは無関係。tbs 含まず & 現在も期間無しなら判定不要。
    const href = link.href;
    if (!href.includes('/search')) return;
    if (!href.includes('tbs=') && !currentPeriodKey) return;

    try {
      const linkUrl = new URL(href);
      if (linkUrl.hostname !== cachedCurrentUrl.hostname) return;
      if (linkUrl.pathname !== '/search') return;
      // 同じ検索語・検索タイプ内の期間変更だけを Google 検索ツールの後勝ちとみなす。
      // 関連検索や udm ベースの画像・ショッピング・AI モード切替は通常ナビゲーションとして
      // DNR に委ね、維持モードを解除しない。
      if (!isSameSearchContext(cachedCurrentUrl, linkUrl)) return;

      const linkPeriodKey = periodKey(linkUrl.searchParams.get(TBS_PARAM_KEY));

      // 期間が変わっていない → 期間以外の tbs 変更なので対象外
      if (linkPeriodKey === currentPeriodKey) return;

      if (linkPeriodKey === null) {
        // 期間が消えるリンク（「期間指定なし」を選んだ）
        // 検索結果内のリンクは対象外
        if (link.closest('#rso')) return;
      }

      // 新しいタブ・ウィンドウで開く操作はブラウザ既定の遷移方法を維持する。
      // 後勝ちの状態更新だけは送り、現在タブを強制遷移させない。
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
        sendSettingsMessage({ type: 'updateQdr', qdr: '', keepSetting: false })
          .catch((err) => console.warn('[SearchClock] 設定更新エラー:', err?.message ?? err));
        return;
      }

      e.preventDefault();
      // linkUrl.href は new URL() で正規化・hostname 検証済みの値を使う（href 直渡しより防御的）
      // 第3引数 true: 後勝ちは「拡張機能を自動オフ」なので keepSetting も落とす。
      // 落とさないと storage.qdr='' で DNR ルールが無いのにモードチップだけ「維持中」に
      // 残り、次の検索フォーム実行で絞り込まれない偽の維持表示になる。
      // 期間なしへのリンクで維持を解除できないときは、期間が付け直されるため「オフ」と同じ扱いにする。
      const releaseOnly = linkPeriodKey === null && settings.keepSetting;
      sendQdrAndNavigate('', linkUrl.href, true, releaseOnly ? () => showReleaseFailure() : undefined);
    } catch (err) {
      console.warn('[SearchClock] リンク処理エラー:', err instanceof Error ? err.message : err);
    }
  };
  document.addEventListener('click', clickHandler, true);

  // bfcache 復元時に状態を再評価（cachedCurrentUrl が古いままだと clickHandler が誤判定するため）
  const pageshowHandler = (e) => {
    if (!e.persisted) return;
    // 戻る前に残っていたタイマー・送信で、復元したページの遷移や古い値の再送を起こさない
    cancelNavigation();
    unsettledMessage = null;
    lastMessageId++;
    cachedCurrentUrl = new URL(window.location.href);
    currentQdr = urlQdr(cachedCurrentUrl);
    customRange = urlCustomRange(cachedCurrentUrl);
    currentPeriodKey = periodKey(cachedCurrentUrl.searchParams.get(TBS_PARAM_KEY));
    endPending();
    carriedQdr = null;
    saveFailed = false;
    render();
    reloadSettings();
  };
  window.addEventListener('pageshow', pageshowHandler);

  // root を先に挿入してから監視を開始（observe を先に呼ぶと、Google ページの動的更新で
  // 「root がまだ body に入っていない」状態で cleanup が即発火してしまう）
  const slot = findSlot();
  placeRoot(root, slot);
  const slotParent = root.parentNode;

  // 固定表示は検索結果に重なり得るため、そのときだけ小さなボタンへ畳めるようにする
  const applyCollapsed = () => {
    const isFloat = slot.mode === 'float';
    const collapsed = isFloat && panelCollapsed;
    refs.collapse.hidden = !isFloat;
    refs.panel.hidden = collapsed;
    refs.pill.hidden = !collapsed;
    root.style.width = collapsed ? 'auto' : `${PANEL_WIDTH}px`;
  };
  const toggleCollapsed = (collapsed) => {
    panelCollapsed = collapsed;
    applyCollapsed();
    (collapsed ? refs.pill : refs.collapse).focus();
    savePanelCollapsed();
  };
  refs.collapse.addEventListener('click', () => toggleCollapsed(true));
  refs.pill.addEventListener('click', () => toggleCollapsed(false));
  applyCollapsed();

  // 破棄時の後始末。親と祖父母の両方を observe しているため同一フレームで 2 回 callback されうる。
  // cleaned フラグで二重実行を防止する。
  let cleaned = false;
  let resizeTimer = null;
  const teardown = () => {
    cleaned = true;
    if (pendingTimer !== null) carriedQdr = pendingQdr;
    chrome.storage.onChanged.removeListener(storageListener);
    document.removeEventListener('click', clickHandler, true);
    window.removeEventListener('pageshow', pageshowHandler);
    window.removeEventListener('resize', resizeHandler);
    clearTimeout(resizeTimer);
    clearTimeout(pendingTimer);
    observer.disconnect();
  };
  // 画面幅の変化や #rhs の後出しで最適な差し込み先が変わったら作り直す。
  // 表示状態は URL と storage が正本。それ以外の失敗表示（saveFailed）と切り替え中の期間（carriedQdr）は引き継ぐ。
  const remountIfSlotChanged = () => {
    if (findSlot().mode === slot.mode) return;
    teardown();
    root.remove();
    initSearchClock();
  };

  // ルートの親と、その親の childList を監視することで、
  //   - root が差し込み先から取り除かれるケース
  //   - 差し込み先自体が差し替えられる SPA 的遷移
  //   - 右カラム (#rhs) が後から挿入されるケース
  // を捕捉。subtree: true は Google ページの mutation 頻度が高すぎて重いので使わない。
  const observer = new MutationObserver(() => {
    if (cleaned) return;
    if (!root.isConnected) {
      teardown();
      // 検索結果ごと差し替わったら、前の表示は引き継がない（Sonoyo の列だけが消えた場合は引き継ぐ）
      if (!injectionTarget.isConnected) {
        saveFailed = false;
        carriedQdr = null;
      }
      waitForInjectionTarget();
      return;
    }
    remountIfSlotChanged();
  });
  observer.observe(slotParent, { childList: true });
  if (slotParent.parentNode) {
    observer.observe(slotParent.parentNode, { childList: true });
  }

  const resizeHandler = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!cleaned) remountIfSlotChanged();
    }, 150);
  };
  window.addEventListener('resize', resizeHandler);
}

// パネル下部の短い案内。保存の失敗 → 維持中の期間のずれ → 維持できない理由の順に優先する
function noteText({ qdr, settings, saveFailed }, canKeep) {
  if (saveFailed) return Localizer.t('noteSaveFailed', undefined, "Couldn't save. Please try again.");
  if (settings.keepSetting) {
    if (settings.qdr === qdr && qdr) return '';
    const next = qdrToLabel(VALID_QDR_VALUES.has(settings.qdr) ? settings.qdr : '');
    return Localizer.t('noteNextSearch', next, `Next search: ${next}`);
  }
  return canKeep ? '' : Localizer.t('noteChoosePeriod', undefined, 'Choose a period to keep it');
}

function keepTitle({ qdr, customRange, settings }, canKeep) {
  if (settings.keepSetting) return Localizer.t('keepTitleKeeping', undefined, 'Keeping the period: it also applies to your next search.');
  if (canKeep) return Localizer.t('keepTitleOnce', undefined, 'Once only: turns off automatically on your next search.');
  return qdr || customRange
    ? Localizer.t('keepTitleGoogleSet', undefined, 'Showing a period set by Google. Choose a preset to keep it.')
    : Localizer.t('keepTitleNeedPeriod', undefined, "Choose a period first. It can't be kept while unset.");
}

// UI 全体の状態を更新
//   qdr / customRange: URL から導出したこのページの絞り込み
//   settings: 保存済みの維持設定（次の検索に効く値）
// refs は initSearchClock で一度だけキャッシュされた DOM 参照
function updateUI(refs, state) {
  const { qdr, customRange, settings } = state;
  const { keepSetting } = settings;
  const hasPeriod = !!qdr || !!customRange;
  for (const radio of refs.radios) {
    // 「期間を指定」中はどれも選択しない。「オフ」を選択済みにすると解除の操作ができなくなる
    radio.checked = radio.value === qdr && (!!qdr || !customRange);
  }

  const label = periodToLabel(qdr, customRange);
  // 同じ文言の書き直しで読み上げが繰り返されないよう、変わったときだけ更新する
  if (refs.status.textContent !== label) refs.status.textContent = label;
  refs.status.title = label;
  refs.panel.classList.toggle('is-active', hasPeriod);

  const canKeep = !!qdr && VALID_QDR_VALUES.has(qdr);
  // 期間未設定またはプリセット外の期間で維持 ON にすると、background が値を受理できず
  // バッジだけ「維持中」になる偽状態が成立する。先にプリセット選択を促すため disable。
  // ただし既に維持 ON の状態では disable しない。ON のまま操作不能にすると
  // 「維持中表示だが解除できない」袋小路になるため（ON 方向だけを change ハンドラで拒否する）。
  refs.keepInput.disabled = !canKeep && !keepSetting;
  refs.keepInput.checked = !!keepSetting;
  refs.keepWrap.title = keepTitle(state, canKeep);
  const note = noteText(state, canKeep);
  if (refs.note.textContent !== note) refs.note.textContent = note;
  refs.note.classList.toggle('is-error', state.saveFailed);
  // モード表示: ON=keep / OFF=once（常時表示で「壊れた」誤認を防ぐ）
  const mode = keepSetting ? 'keep' : 'once';
  refs.modeChip.textContent = keepSetting
    ? Localizer.t('modeChipKeep', undefined, 'Kept')
    : Localizer.t('modeChipOnce', undefined, 'Once only');
  refs.modeChip.dataset.mode = mode;
  // 畳むと案内が隠れるため、次の検索の期間と保存の失敗はボタンにも出す
  const pillNote = keepSetting || state.saveFailed ? note || refs.modeChip.textContent : '';
  refs.pillLabel.textContent = pillNote ? `${label} · ${pillNote}` : label;
}

// DOM 要素を 1 行で組み立てる小さなヘルパ。
// buildPanel の「createElement → className → id → textContent → appendChild」の繰り返しを畳み、
// 段の構成（どの要素がどの親に入るか）をコードの入れ子で読めるようにする。
// innerHTML は使わず、文字列は textContent だけで入れる（将来的な XSS 混入を防止）。
//   props: className / id / text / dataset / attrs（setAttribute で設定する属性）/
//          それ以外のキー（type / name / value 等）はプロパティとしてそのまま代入
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  const { className, id, text, dataset, attrs, ...rest } = props;
  // type 等を先に代入し、旧実装と同じ属性順（type → id → aria-*）の DOM を保つ
  Object.assign(node, rest);
  if (className) node.className = className;
  if (id) node.id = id;
  if (dataset) Object.assign(node.dataset, dataset);
  for (const [name, value] of Object.entries(attrs ?? {})) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  for (const child of children) node.appendChild(child);
  return node;
}

// プリセット 1 個分（radio + chip）。value='' は「オフ」として別配色にする。
function buildPresetChip({ shortKey, en, value }) {
  return el('label', { className: 'sc-preset', dataset: value ? undefined : { off: 'true' } }, [
    el('input', { type: 'radio', name: 'qdr', value }),
    el('span', { className: 'sc-chip' }, [
      el('span', { className: 'sc-chip-label', text: Localizer.t(shortKey, undefined, en) }),
    ]),
  ]);
}

// パネルを DOM API で組み立てる。サイドに置く縦長コンパクト構成:
//   1 段目: mark · title …… モードチップ（固定表示では折りたたみボタンも）
//   2 段目: 状態
//   3 段目: プリセット（4 列グリッド）
//   4 段目: 案内 …… 「期間を維持」switch
// id 付きの要素は initSearchClock の refs と updateUI が参照する。
function buildPanel() {
  return el('div', { className: 'sc-panel', id: 'sc-panel' }, [
    // ─── ヘッダー ─────
    el('div', { className: 'sc-header' }, [
      el('span', { className: 'sc-mark' }, [buildLogoSvg(12)]),
      el('span', { className: 'sc-title', text: 'SearchClock' }),
      // モードチップ（右寄せ・現在のモードを常時可視化、once 誤認防止）
      el('span', { className: 'sc-mode-chip', id: 'sc-mode-chip', dataset: { mode: 'once' }, text: Localizer.t('modeChipOnce', undefined, 'Once only') }),
      el('button', {
        type: 'button',
        className: 'sc-collapse',
        id: 'sc-collapse',
        hidden: true,
        title: Localizer.t('collapsePanel', undefined, 'Collapse panel'),
        attrs: { 'aria-label': Localizer.t('collapsePanel', undefined, 'Collapse panel') },
      }, [buildIconSvg(14, [['polyline', { points: '6,9 12,15 18,9' }]])]),
    ]),
    // ─── 状態行 ─────
    el('div', { className: 'sc-status-row' }, [
      el('span', { className: 'sc-status', id: 'sc-status', text: Localizer.t('statusNone', undefined, 'No period set') }),
    ]),
    // ─── プリセット（4 列グリッド） ─────
    el('div', {
      className: 'sc-presets',
      id: 'sc-presets',
      attrs: { role: 'radiogroup', 'aria-label': Localizer.t('periodGroupLabel', undefined, 'Search period') },
    }, PRESETS.map(buildPresetChip)),
    // ─── フッター：案内 + 「期間を維持」switch ─────
    el('div', { className: 'sc-footer' }, [
      el('span', { className: 'sc-note', id: 'sc-note' }),
      el('label', { className: 'sc-keep', id: 'sc-keep' }, [
        el('span', { className: 'sc-keep-label', text: Localizer.t('keepLabel', undefined, 'Keep period') }),
        el('span', { className: 'sc-keep-switch' }, [
          el('input', { type: 'checkbox', id: 'sc-keep-input', attrs: { 'aria-label': Localizer.t('keepLabel', undefined, 'Keep period'), 'aria-describedby': 'sc-note' } }),
          el('span', { className: 'sc-keep-track', attrs: { 'aria-hidden': 'true' } }),
        ]),
      ]),
    ]),
  ]);
}

// 固定表示のパネルを畳んだときの小さなボタン。押すとパネルへ戻る
function buildPill() {
  return el('button', {
    type: 'button',
    className: 'sc-pill',
    id: 'sc-pill',
    hidden: true,
    title: Localizer.t('expandPanel', undefined, 'Open SearchClock panel'),
    attrs: { 'aria-expanded': 'false' },
  }, [
    buildLogoSvg(14),
    el('span', { className: 'sc-pill-label', id: 'sc-pill-label' }),
  ]);
}

function buildLogoSvg(size) {
  return buildIconSvg(size, [
    ['circle', { cx: 12, cy: 12, r: 10 }],
    ['polyline', { points: '12,6 12,12 16,14' }],
  ]);
}

// 線だけの装飾アイコン。意味は隣の文字か aria-label が担う
function buildIconSvg(size, shapes) {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const create = (tag, attrs) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
    return node;
  };
  const svg = create('svg', {
    class: 'sc-logo',
    viewBox: '0 0 24 24',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  });
  svg.append(...shapes.map(([tag, attrs]) => create(tag, attrs)));
  return svg;
}

// フォントは system font fallback のみ（フィンガープリント窓口を閉じるため
// web_accessible_resources でのフォント公開は廃止）
// Hiragino Sans / Noto Sans JP / Segoe UI が日本語環境ではほぼ常に利用可能

// テーマ変数（無彩色寄りのグラファイト 1 本のランプ。アクセントはインクブルー）
// アクセントの用途は選択中のチップ・維持スイッチ ON・フォーカスリングだけ
// （バッジ用の ACCENT_COLOR とは別に、パネル専用の値をここで持つ）
const THEME_DARK = `
    :host {
      --ink: #ececea;
      --ink-soft: #b4b6ba;
      --ink-faint: #8d9095;
      --paper: #1f2023;
      --paper-deep: #17181a;
      --paper-card: #28292c;
      --rule: #3a3b3f;
      --rule-strong: #4c4e53;
      --accent: #8fb4d9;
      --error: #f0a49a;
      --on-accent: #101418;
    }
  `;
const THEME_LIGHT = `
    :host {
      --ink: #1f2124;
      --ink-soft: #52565b;
      --ink-faint: #6b6f74;
      --paper: #f7f7f6;
      --paper-deep: #ededec;
      --paper-card: #ffffff;
      --rule: #dcdcda;
      --rule-strong: #c2c3c0;
      --accent: #2f5d8a;
      --error: #a3352a;
      --on-accent: #ffffff;
    }
  `;

// 注入パネル: サイドに置く縦長コンパクト構成（幅 PANEL_WIDTH、配置は placeRoot のインライン style）
const STYLES_COMMON = `
    :host {
      all: initial;
      display: block;
      width: ${PANEL_WIDTH}px;
      margin: 0;
      font-family: var(--sc-sans, "Hiragino Sans", "Noto Sans JP", "Segoe UI", system-ui, sans-serif);
      font-size: 12px;
      font-weight: 400;
      line-height: 1.4;
      letter-spacing: 0;
      font-variant-numeric: tabular-nums;
      color: var(--ink);
      --sc-ease: ease;
    }

    .sc-panel {
      background: var(--paper);
      border: 1px solid var(--rule);
      border-radius: 12px;
      overflow: hidden;
    }

    /* ── Header（mark · title …… モードチップ） ─────────── */
    .sc-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px 4px;
      min-height: 28px;
      flex-wrap: nowrap;
      overflow: hidden;
    }
    .sc-header .sc-mode-chip { margin-left: auto; }

    /* ── 状態行 ─────────── */
    .sc-status-row {
      display: flex;
      align-items: baseline;
      gap: 8px;
      padding: 0 12px 8px;
      border-bottom: 1px solid var(--rule);
      flex-wrap: nowrap;
      overflow: hidden;
    }
    .sc-mark {
      display: inline-grid; place-items: center;
      width: 16px; height: 16px;
      color: var(--ink-soft);
      flex-shrink: 0;
      align-self: center;
    }
    .sc-logo { display: block; }

    .sc-title {
      font-size: 13px;
      font-weight: 500;
      color: var(--ink);
      flex-shrink: 0;
    }

    .sc-status {
      font-size: 12px;
      font-weight: 400;
      color: var(--ink-soft);
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .sc-panel.is-active .sc-status { color: var(--ink); }

    /* ── Mode chip（1回限り / 維持中の常時可視化） ── */
    .sc-mode-chip {
      font-size: 11px;
      font-weight: 400;
      flex-shrink: 0;
      white-space: nowrap;
      color: var(--ink-faint);
      transition: color 120ms var(--sc-ease);
    }
    .sc-mode-chip[data-mode="keep"] {
      color: var(--ink-soft);
    }

    /* ── 折りたたみ（固定表示のときだけ） ── */
    .sc-collapse {
      display: grid;
      place-items: center;
      width: 28px;
      height: 28px;
      margin: -4px -4px -4px 0;
      padding: 0;
      flex-shrink: 0;
      color: var(--ink-soft);
      background: var(--paper-card);
      border: 1px solid var(--rule);
      border-radius: 8px;
      cursor: pointer;
    }
    .sc-collapse:hover, .sc-pill:hover { border-color: var(--rule-strong); }
    .sc-collapse:focus-visible, .sc-pill:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .sc-pill {
      display: flex;
      align-items: center;
      gap: 8px;
      max-width: 100%;
      min-height: 36px;
      padding: 4px 12px;
      font: inherit;
      font-weight: 500;
      color: var(--ink);
      background: var(--paper);
      border: 1px solid var(--rule-strong);
      border-radius: 12px;
      cursor: pointer;
    }
    .sc-pill .sc-logo { flex-shrink: 0; color: var(--ink-soft); }
    .sc-pill-label {
      min-width: 0;
      overflow-wrap: anywhere;
      text-align: start;
    }
    [hidden] { display: none !important; }

    /* ── Footer（案内 …… 期間を維持） ─────────────── */
    .sc-note {
      flex: 1;
      min-width: 0;
      color: var(--ink-soft);
      overflow-wrap: anywhere;
    }
    .sc-note.is-error { color: var(--error); font-weight: 500; }
    .sc-footer {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 0 12px 12px;
    }

    /* ── Switch（期間を維持） ─────────────── */
    .sc-keep {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 4px 8px 4px 12px;
      background: var(--paper-card);
      border: 1px solid var(--rule);
      border-radius: 8px;
      cursor: pointer;
      flex-shrink: 0;
      transition:
        background-color 120ms var(--sc-ease),
        border-color 120ms var(--sc-ease);
    }
    .sc-keep:hover {
      border-color: var(--rule-strong);
    }
    .sc-keep-label {
      font-size: 12px;
      color: var(--ink-soft);
      font-weight: 400;
      user-select: none;
      transition: color 120ms var(--sc-ease);
    }
    .sc-keep:hover .sc-keep-label { color: var(--ink); }
    .sc-keep:has(input:checked) .sc-keep-label {
      color: var(--ink);
    }
    .sc-keep:has(input:focus-visible) {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }

    .sc-keep-switch {
      position: relative;
      width: 28px;
      height: 16px;
      flex-shrink: 0;
    }
    .sc-keep-switch input {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      margin: 0;
      opacity: 0;
      cursor: pointer;
      z-index: 2;
    }
    .sc-keep-track {
      position: absolute;
      inset: 0;
      background: var(--rule-strong);
      border-radius: 4px;
      transition: background-color 120ms var(--sc-ease);
    }
    .sc-keep-track::before {
      content: "";
      position: absolute;
      width: 12px;
      height: 12px;
      top: 2px;
      left: 2px;
      background: var(--paper-card);
      border-radius: 2px;
      transition: transform 120ms var(--sc-ease);
    }
    .sc-keep-switch input:checked + .sc-keep-track {
      background: var(--accent);
    }
    .sc-keep-switch input:checked + .sc-keep-track::before {
      transform: translateX(12px);
      background: var(--on-accent);
    }

    /* ── Presets（幅 380px で 4 列 × 3 段に収める） ──────────── */
    .sc-presets {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 4px;
      padding: 8px 12px;
    }

    .sc-preset {
      cursor: pointer;
      display: block;
      position: relative;
    }
    .sc-preset input[type="radio"] {
      position: absolute;
      opacity: 0;
      pointer-events: none;
      inset: 0;
    }

    .sc-chip {
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 4px;
      background: var(--paper-card);
      border: 1px solid var(--rule);
      border-radius: 8px;
      transition:
        border-color 120ms var(--sc-ease),
        background-color 120ms var(--sc-ease),
        color 120ms var(--sc-ease);
      user-select: none;
      text-align: center;
      min-height: 32px;
      box-sizing: border-box;
      white-space: nowrap;
      overflow: hidden;
    }
    .sc-chip-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--ink);
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .sc-preset:hover .sc-chip {
      border-color: var(--rule-strong);
    }

    .sc-preset input:checked + .sc-chip {
      border-color: var(--accent);
      background: var(--accent);
    }
    .sc-preset input:checked + .sc-chip .sc-chip-label { color: var(--on-accent); }

    /* 「オフ」の選択中はアクセントを使わず、面と罫線だけで示す */
    .sc-preset[data-off="true"] input:checked + .sc-chip {
      background: var(--paper-deep);
      border-color: var(--ink-soft);
    }
    .sc-preset[data-off="true"] input:checked + .sc-chip .sc-chip-label { color: var(--ink); }

    .sc-preset input:focus-visible + .sc-chip {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }

    /* 維持できない間は、押せるオフの状態と見分けられるようにする */
    .sc-keep:has(input:disabled) {
      background: transparent;
      border-color: var(--rule);
      cursor: not-allowed;
    }
    .sc-keep:has(input:disabled) .sc-keep-label { color: var(--ink-faint); }
    .sc-keep-switch input:disabled { cursor: not-allowed; }
    .sc-keep-switch input:disabled + .sc-keep-track { opacity: 0.45; }

    /* 強制カラー（ハイコントラスト）では背景色が消えるため、選択とスイッチの状態をシステム色で示す */
    @media (forced-colors: active) {
      .sc-preset input:checked + .sc-chip,
      .sc-preset[data-off="true"] input:checked + .sc-chip {
        forced-color-adjust: none;
        background: Highlight;
        border-color: Highlight;
      }
      .sc-preset input:checked + .sc-chip .sc-chip-label,
      .sc-preset[data-off="true"] input:checked + .sc-chip .sc-chip-label { color: HighlightText; }
      .sc-preset input:focus-visible + .sc-chip { outline-color: CanvasText; }
      .sc-keep-track {
        forced-color-adjust: none;
        background: Canvas;
        box-shadow: 0 0 0 1px CanvasText;
      }
      .sc-keep-track::before { background: CanvasText; }
      .sc-keep-switch input:checked + .sc-keep-track { background: Highlight; }
      .sc-keep-switch input:checked + .sc-keep-track::before { background: HighlightText; }
      .sc-keep:has(input:disabled) .sc-keep-label { color: GrayText; }
      .sc-keep-switch input:disabled + .sc-keep-track { opacity: 1; box-shadow: 0 0 0 1px GrayText; }
      .sc-keep-switch input:disabled + .sc-keep-track::before { background: GrayText; }
    }

    @media (prefers-reduced-motion: reduce) {
      * { transition: none !important; animation: none !important; }
    }
  `;

// テーマ別 CSS をモジュール初期化時に 1 度だけ構築（毎ページの concat コストを排除）
const STYLES_DARK = THEME_DARK + STYLES_COMMON;
const STYLES_LIGHT = THEME_LIGHT + STYLES_COMMON;

function getStyles(dark) {
  return dark ? STYLES_DARK : STYLES_LIGHT;
}

// 全 const/function 宣言の初期化後に注入を起動（const は巻き上げされず TDZ になるため、
// 冒頭で initSearchClock を呼ぶと STYLES_DARK/LIGHT 参照が ReferenceError になる）。
// DOM上の既存要素で多重注入を防止（content scriptのletフラグはナビゲーションでリセットされるため不可）
// 保存済みの言語と折りたたみ状態を読み込んでから注入する（読み込み前に作ると標準言語で一瞬出るため）。
Promise.all([Localizer.ready, loadPanelCollapsed()]).then(() => {
  if (!document.getElementById('searchclock-root')) {
    initSearchClock();
  }
});
