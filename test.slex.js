// ==UserScript==
// @name UPC Test 13
// @description EasyList CSS filter parser and DOM cleaner test
// @include https://*/*
// ==/UserScript==

(function () {
    'use strict';

    var VERSION = '13.0';
    var FILTER_HIDDEN_ATTR = 'data-upc-filter-hidden';
    var FILTER_STYLE_ID = 'upc-filter-style';

    function mark() {
        try {
            var uiVisible = true;
            var hidden = [];
            var filterHidden = [];
            var autoTimer = null;

            // ----------------------------------------
            // UI
            // ----------------------------------------

            var banner = document.createElement('div');
            banner.textContent = 'UPC 13: EasyList CSS Engine';
            banner.style.cssText =
                'position:fixed;bottom:0;left:0;z-index:2147483647;' +
                'background:#06c;color:#fff;padding:6px 10px;' +
                'font:14px sans-serif;';
            document.body.appendChild(banner);

            var panel = document.createElement('div');
            panel.id = 'upc-t13-panel';
            panel.style.cssText =
                'position:fixed;top:0;left:0;right:0;' +
                'max-height:70vh;overflow:auto;box-sizing:border-box;' +
                'z-index:2147483646;background:#fff;color:#000;' +
                'border:3px solid #06c;padding:8px;' +
                'font:14px sans-serif;';

            var toggleBtn = document.createElement('button');
            toggleBtn.textContent = 'UPC表示';
            toggleBtn.style.cssText =
                'display:none;position:fixed;top:8px;right:8px;' +
                'z-index:2147483647;font-size:13px;padding:6px 10px;' +
                'background:#06c;color:#fff;border:0;border-radius:4px;';

            function makeButton(label) {
                var btn = document.createElement('button');
                btn.textContent = label;
                btn.style.cssText =
                    'font-size:14px;padding:8px;margin:2px 4px 5px 0;';
                return btn;
            }

            var btnScan = makeButton('検出');
            var btnHide = makeButton('手動で隠す');
            var btnRestore = makeButton('手動分を復元');
            var btnApply = makeButton('フィルター解析・適用');
            var btnClear = makeButton('フィルター解除');
            var btnToggle = makeButton('パネルを隠す');

            var filterInput = document.createElement('textarea');
            filterInput.placeholder =
                'ここにEasyList形式のCSSフィルターを貼り付けます。\n' +
                '例:\n' +
                'example.com##.ad-banner\n' +
                '##.sponsored-content\n' +
                'example.com#@#.ad-banner';
            filterInput.style.cssText =
                'display:block;width:100%;height:105px;' +
                'box-sizing:border-box;margin:5px 0;padding:6px;' +
                'font:12px/1.4 monospace;';

            var output = document.createElement('pre');
            output.style.cssText =
                'margin:5px 0 0;padding:7px;background:#eef;' +
                'font:12px/1.4 monospace;white-space:pre-wrap;' +
                'word-break:break-all;';

            output.textContent =
                'UPC Test ' + VERSION + '\n' +
                'ホスト: ' + location.hostname + '\n' +
                'パネル表示OK。\n' +
                'フィルター欄にルールを入力して解析・適用できます。';

            panel.appendChild(btnScan);
            panel.appendChild(btnHide);
            panel.appendChild(btnRestore);
            panel.appendChild(document.createElement('hr'));

            var filterTitle = document.createElement('div');
            filterTitle.textContent = 'EasyList CSSフィルター入力';
            filterTitle.style.cssText = 'font-weight:bold;margin:5px 0;';
            panel.appendChild(filterTitle);
            panel.appendChild(filterInput);
            panel.appendChild(btnApply);
            panel.appendChild(btnClear);
            panel.appendChild(btnToggle);
            panel.appendChild(output);

            document.body.appendChild(panel);
            document.body.appendChild(toggleBtn);

            function setUiVisible(visible) {
                uiVisible = !!visible;
                panel.style.display = uiVisible ? '' : 'none';
                banner.style.display = uiVisible ? '' : 'none';
                toggleBtn.style.display = uiVisible ? 'none' : '';
            }

            btnToggle.addEventListener('click', function () {
                setUiVisible(false);
            });

            toggleBtn.addEventListener('click', function () {
                setUiVisible(true);
            });

            // ----------------------------------------
            // Protection
            // ----------------------------------------

            var PROTECT_TAGS = {
                HTML: 1,
                BODY: 1,
                MAIN: 1,
                ARTICLE: 1
            };

            function isProtected(el) {
                if (!el || el.nodeType !== 1) return true;

                if (PROTECT_TAGS[el.tagName.toUpperCase()]) {
                    return true;
                }

                if (el === panel || el === banner || el === toggleBtn) {
                    return true;
                }

                if (panel.contains(el) || el.contains(panel)) {
                    return true;
                }

                if (banner.contains(el) || el.contains(banner)) {
                    return true;
                }

                if (toggleBtn.contains(el) || el.contains(toggleBtn)) {
                    return true;
                }

                // ページ全体を包む親要素などは保護する
                var important = el.querySelector &&
                    el.querySelector('main, article');

                if (important) return true;

                return false;
            }

            function describe(el) {
                var s = el.tagName.toLowerCase();

                if (el.id) s += '#' + el.id;

                if (typeof el.className === 'string' && el.className) {
                    s += '.' + el.className.replace(/\s+/g, '.');
                }

                if (s.length > 65) {
                    s = s.slice(0, 65) + '...';
                }

                return s + ' [' +
                    el.offsetWidth + 'x' + el.offsetHeight + ']';
            }

            // ----------------------------------------
            // Existing manual detection / hide
            // ----------------------------------------

            var SELECTORS = [
                '.ad',
                '.ads',
                '.advertisement',
                '[id^="yads_all_"][id$="_ad"]'
            ];

            function collect() {
                var found = [];
                var blocked = [];
                var seen = [];

                for (var s = 0; s < SELECTORS.length; s++) {
                    var els;

                    try {
                        els = document.querySelectorAll(SELECTORS[s]);
                    } catch (e) {
                        continue;
                    }

                    for (var i = 0; i < els.length; i++) {
                        var el = els[i];

                        if (seen.indexOf(el) >= 0) continue;
                        seen.push(el);

                        if (el.getAttribute('data-upc-hidden')) {
                            continue;
                        }

                        if (isProtected(el)) {
                            blocked.push(el);
                        } else {
                            found.push(el);
                        }
                    }
                }

                return {
                    found: found,
                    blocked: blocked
                };
            }

            function listElements(arr, max) {
                var result = '';

                for (var i = 0; i < arr.length && i < max; i++) {
                    result += '  ' + describe(arr[i]) + '\n';
                }

                if (arr.length > max) {
                    result += '  ...他' + (arr.length - max) + '件\n';
                }

                return result;
            }

            btnScan.addEventListener('click', function () {
                try {
                    var r = collect();

                    output.textContent =
                        'UPC検出結果\n' +
                        'ホスト: ' + location.hostname + '\n' +
                        '一致: ' + r.found.length + '件\n' +
                        '保護対象: ' + r.blocked.length + '件\n' +
                        '手動で隠した要素: ' + hidden.length + '件\n' +
                        'フィルターで隠した要素: ' +
                        filterHidden.length + '件\n\n' +
                        listElements(r.found, 20);
                } catch (e) {
                    output.textContent = 'SCAN ERROR: ' + e.message;
                }
            });

            function manualHide() {
                var r = collect();
                var count = 0;

                for (var i = 0; i < r.found.length; i++) {
                    var el = r.found[i];

                    hidden.push({
                        el: el,
                        display: el.style.getPropertyValue('display'),
                        priority: el.style.getPropertyPriority('display')
                    });

                    el.setAttribute('data-upc-hidden', '1');
                    el.style.setProperty('display', 'none', 'important');
                    count++;
                }

                return count;
            }

            function manualRestore() {
                var count = hidden.length;

                for (var i = hidden.length - 1; i >= 0; i--) {
                    var h = hidden[i];

                    if (!h.el || !h.el.style) continue;

                    if (h.display) {
                        h.el.style.setProperty(
                            'display',
                            h.display,
                            h.priority
                        );
                    } else {
                        h.el.style.removeProperty('display');
                    }

                    h.el.removeAttribute('data-upc-hidden');
                }

                hidden = [];
                return count;
            }

            btnHide.addEventListener('click', function () {
                try {
                    var count = manualHide();
                    output.textContent =
                        count + '件を手動で隠しました。\n' +
                        '「手動分を復元」で元に戻せます。';

                    autoStart();
                } catch (e) {
                    output.textContent = 'HIDE ERROR: ' + e.message;
                }
            });

            btnRestore.addEventListener('click', function () {
                try {
                    var count = manualRestore();
                    autoStop();

                    output.textContent =
                        count + '件を復元しました。\n' +
                        'Yahoo自動処理も停止しました。';
                } catch (e) {
                    output.textContent = 'RESTORE ERROR: ' + e.message;
                }
            });

            // ----------------------------------------
            // EasyList-compatible cosmetic parser
            // ----------------------------------------

            function domainMatches(host, domain) {
                host = host.toLowerCase();
                domain = domain.toLowerCase();

                return host === domain ||
                    host.slice(-(domain.length + 1)) === '.' + domain;
            }

            function domainApplies(domainText, host) {
                if (!domainText) return true;

                var domains = domainText.split(',');
                var included = false;
                var hasPositive = false;

                for (var i = 0; i < domains.length; i++) {
                    var item = domains[i].trim().toLowerCase();

                    if (!item) continue;

                    var excluded = item.charAt(0) === '~';
                    var domain = excluded ? item.slice(1) : item;

                    if (!domain) continue;

                    if (!excluded) hasPositive = true;

                    if (domainMatches(host, domain)) {
                        if (excluded) return false;
                        included = true;
                    }
                }

                // Positive domainがある場合は一致が必要
                if (hasPositive) return included;

                // 除外ドメインだけなら、それ以外の全サイトに適用
                return true;
            }

            function parseCosmeticFilters(text, host) {
                var lines = text.split(/\r?\n/);
                var normalRules = [];
                var exceptionRules = [];
                var unsupported = 0;
                var invalid = 0;
                var duplicates = 0;
                var ignored = 0;

                var normalSeen = {};
                var exceptionSeen = {};

                for (var i = 0; i < lines.length; i++) {
                    var line = lines[i].trim();

                    if (!line) continue;

                    // コメント・ヘッダー
                    if (line.charAt(0) === '!') {
                        ignored++;
                        continue;
                    }

                    if (line.charAt(0) === '[') {
                        ignored++;
                        continue;
                    }

                    var exceptionPos = line.indexOf('#@#');
                    var normalPos = line.indexOf('##');

                    var isException = exceptionPos >= 0;
                    var pos = isException ? exceptionPos : normalPos;

                    if (pos < 0) {
                        // ネットワークフィルター等は対象外
                        unsupported++;
                        continue;
                    }

                    var domainText = line.slice(0, pos).trim();
                    var selector = line.slice(
                        pos + (isException ? 3 : 2)
                    ).trim();

                    if (!selector) {
                        invalid++;
                        continue;
                    }

                    if (!domainApplies(domainText, host)) {
                        continue;
                    }

                    // CSSセレクタとして解析可能か確認
                    try {
                        document.querySelectorAll(selector);
                    } catch (e) {
                        invalid++;
                        continue;
                    }

                    var key = selector;

                    if (isException) {
                        if (exceptionSeen[key]) {
                            duplicates++;
                            continue;
                        }

                        exceptionSeen[key] = true;
                        exceptionRules.push(selector);
                    } else {
                        if (normalSeen[key]) {
                            duplicates++;
                            continue;
                        }

                        normalSeen[key] = true;
                        normalRules.push(selector);
                    }
                }

                // 同じセレクタの例外は非表示ルールより優先
                var exceptions = {};

                for (var j = 0; j < exceptionRules.length; j++) {
                    exceptions[exceptionRules[j]] = true;
                }

                var activeRules = [];

                for (var k = 0; k < normalRules.length; k++) {
                    if (!exceptions[normalRules[k]]) {
                        activeRules.push(normalRules[k]);
                    }
                }

                return {
                    rules: activeRules,
                    exceptions: exceptionRules.length,
                    unsupported: unsupported,
                    invalid: invalid,
                    duplicates: duplicates,
                    ignored: ignored
                };
            }

            // ----------------------------------------
            // Apply / restore cosmetic filters
            // ----------------------------------------

            function restoreFilterElements() {
                var count = filterHidden.length;

                for (var i = filterHidden.length - 1; i >= 0; i--) {
                    var h = filterHidden[i];
                    var el = h.el;

                    if (!el || !el.style) continue;

                    if (h.display) {
                        el.style.setProperty(
                            'display',
                            h.display,
                            h.priority
                        );
                    } else {
                        el.style.removeProperty('display');
                    }

                    if (h.hadAttr) {
                        el.setAttribute(FILTER_HIDDEN_ATTR, h.attrValue);
                    } else {
                        el.removeAttribute(FILTER_HIDDEN_ATTR);
                    }
                }

                filterHidden = [];

                var oldStyle = document.getElementById(FILTER_STYLE_ID);

                if (oldStyle && oldStyle.parentNode) {
                    oldStyle.parentNode.removeChild(oldStyle);
                }

                return count;
            }

            function applyCosmeticFilters(text) {
                // 前回のフィルター適用状態を解除
                restoreFilterElements();

                var parsed = parseCosmeticFilters(
                    text,
                    location.hostname
                );

                var matched = 0;
                var protectedCount = 0;
                var selectorErrors = 0;
                var seenElements = [];

                for (var i = 0; i < parsed.rules.length; i++) {
                    var selector = parsed.rules[i];
                    var elements;

                    try {
                        elements = document.querySelectorAll(selector);
                    } catch (e) {
                        selectorErrors++;
                        continue;
                    }

                    for (var j = 0; j < elements.length; j++) {
                        var el = elements[j];

                        if (seenElements.indexOf(el) >= 0) {
                            continue;
                        }

                        if (isProtected(el)) {
                            protectedCount++;
                            continue;
                        }

                        seenElements.push(el);

                        var hadAttr = el.hasAttribute(FILTER_HIDDEN_ATTR);
                        var attrValue = el.getAttribute(FILTER_HIDDEN_ATTR);

                        filterHidden.push({
                            el: el,
                            display: el.style.getPropertyValue('display'),
                            priority: el.style.getPropertyPriority('display'),
                            hadAttr: hadAttr,
                            attrValue: attrValue
                        });

                        el.setAttribute(FILTER_HIDDEN_ATTR, '1');
                        el.style.setProperty(
                            'display',
                            'none',
                            'important'
                        );

                        matched++;
                    }
                }

                return {
                    parsed: parsed,
                    matched: matched,
                    protectedCount: protectedCount,
                    selectorErrors: selectorErrors
                };
            }

            btnApply.addEventListener('click', function () {
                try {
                    var text = filterInput.value;

                    if (!text.trim()) {
                        output.textContent =
                            'フィルターが入力されていません。\n' +
                            'ルールを入力してから実行してください。';
                        return;
                    }

                    var result = applyCosmeticFilters(text);
                    var p = result.parsed;

                    output.textContent =
                        'UPC EasyList CSS Engine\n' +
                        '解析・適用結果\n\n' +
                        'ホスト: ' + location.hostname + '\n' +
                        '有効ルール: ' + p.rules.length + '件\n' +
                        '例外ルール: ' + p.exceptions + '件\n' +
                        '重複ルール: ' + p.duplicates + '件\n' +
                        '無効セレクタ: ' + p.invalid + '件\n' +
                        '対象外ルール: ' + p.unsupported + '件\n' +
                        'コメント等: ' + p.ignored + '件\n\n' +
                        '一致要素: ' + result.matched + '件\n' +
                        '保護で除外: ' + result.protectedCount + '件\n' +
                        '適用時エラー: ' + result.selectorErrors + '件\n\n' +
                        '適用した要素:\n' +
                        listElements(seenElements, 20);

                } catch (e) {
                    output.textContent =
                        'FILTER ERROR: ' + e.message;
                }
            });

            btnClear.addEventListener('click', function () {
                try {
                    var count = restoreFilterElements();

                    output.textContent =
                        'フィルターを解除しました。\n' +
                        '復元した要素: ' + count + '件\n' +
                        '手動で隠した要素は別途「手動分を復元」で戻せます。';
                } catch (e) {
                    output.textContent =
                        'FILTER RESTORE ERROR: ' + e.message;
                }
            });

            // ----------------------------------------
            // Yahoo-specific existing automatic mode
            // ----------------------------------------

            var YAHOO = location.hostname === 'm.yahoo.co.jp';

            var YAHOO_CSS =
                '[id^="yads_all_"][id$="_ad"]' +
                '{display:none !important;}';

            function yahooCssOn() {
                if (document.getElementById('upc-yahoo-css')) {
                    return;
                }

                var style = document.createElement('style');
                style.id = 'upc-yahoo-css';
                style.textContent = YAHOO_CSS;

                (document.head || document.documentElement)
                    .appendChild(style);
            }

            function yahooCssOff() {
                var style = document.getElementById('upc-yahoo-css');

                if (style && style.parentNode) {
                    style.parentNode.removeChild(style);
                }
            }

            function autoStart() {
                if (!YAHOO) return;

                yahooCssOn();

                if (!autoTimer) {
                    autoTimer = setInterval(function () {
                        manualHide();
                    }, 2000);
                }
            }

            function autoStop() {
                if (autoTimer) {
                    clearInterval(autoTimer);
                    autoTimer = null;
                }

                yahooCssOff();
            }

            if (YAHOO) {
                autoStart();

                setTimeout(function () {
                    manualHide();
                }, 500);
            }

        } catch (e) {
            var errorBox = document.createElement('div');

            errorBox.textContent =
                'UPC 13 ERROR: ' + (e.message || e);

            errorBox.style.cssText =
                'position:fixed;top:0;left:0;right:0;' +
                'z-index:2147483647;background:#fee;color:#c00;' +
                'padding:8px;font:14px sans-serif;';

            (document.body || document.documentElement)
                .appendChild(errorBox);
        }
    }

    if (document.body) {
        mark();
    } else {
        document.addEventListener('DOMContentLoaded', mark);
    }
})();
