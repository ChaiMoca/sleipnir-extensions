// ==UserScript==
// @name        MyAdCleaner
// @namespace   custom.sleipnir
// @author      666
// @description 広告除去、EasyList・EasyPrivacy解析、通信遮断、広告診断
// @include     http://*
// @include     https://*
// @require api
// @version     2.4.0
// ==/UserScript==

(function () {
    'use strict';

    var VERSION = '2.4.0';
    var shieldId = 'mac-test-button';
    var panelId = 'mac-status-panel';
    var easyListStyleId = 'mac-applied-css-style';
    var privacyStyleId = 'mac-privacy-css-style';
    var siteStyleId = 'sleipnir-game-filter-combined-style';

    var maxCssSelectors = 3000;
    var maxPrivacySelectors = 2000;
    var maxDiagnosticElements = 40;
    var maxDiagnosticSelectors = 3;

    var filtersLoaded = false;
    var filtersLoadScheduled = false;
    var initialized = false;

    /* iframe内ではUI表示・フィルター読込を行わない（トップフレームのみ動作） */
    var isTopFrame = true;
    try {
        isTopFrame = (window.top === window.self);
    } catch (e) {
        isTopFrame = false;
    }
    var observerStarted = false;
    var observer = null;

    var updateTimer = null;
    var countTimer = null;
    var networkStatusTimer = null;

    var updateDelay = 300;
    var countDelay = 700;
    var networkStatusDelay = 1000;

    var diagnosticInitialScanDone = false;
    var siteFilterRunning = false;

    var host = '';
    var isGame8 = false;
    var isGameWith = false;
    var isTargetDomain = false;

    var activeSelectors = [];
    var activePrivacySelectors = [];
    var activeSiteSelectors = [];

    var easyListAppliedCount = 0;
    var privacyAppliedCount = 0;
    var siteAppliedCount = 0;
    var lastElementCount = -1;

    var easyListParsed = false;
    var easyListCssInstalled = false;
    var easyPrivacyFetched = false;
    var easyPrivacyParsed = false;
    var easyPrivacyCssInstalled = false;

    var networkHooksInstalled = false;
    var fetchHookInstalled = false;
    var xhrHookInstalled = false;
    var elementHooksInstalled = false;
    var elementScanScheduled = false;

    /* MutationObserver の作業キュー（追加ノードの検査を間引いて遅延実行する） */
    var observerRoots = [];
    var observerChecks = [];
    var observerCheckIndex = 0;
    var observerOverflow = false;
    var observerWorkScheduled = false;
    var OBSERVER_SLICE_MS = 8;
    var OBSERVER_ROOT_LIMIT = 1500;

    /* 検査済み要素の記録。ルールが変わったとき（epoch更新）だけ再検査する */
    var elementCheckEpoch = 1;
    var checkedElements = (typeof WeakMap === 'function') ? new WeakMap() : null;

    /* 要素遮断のサイト別スイッチ（localStorageはオリジン単位なので、そのままサイト別になる） */
    var ELEMENT_BLOCK_STORAGE_KEY = 'mac-element-block';
    var elementBlockEnabled = true;

    try {
        if (
            window.localStorage &&
            window.localStorage.getItem(ELEMENT_BLOCK_STORAGE_KEY) === 'off'
        ) {
            elementBlockEnabled = false;
        }
    } catch (e) {}
    var nativeElementSetAttribute = null;

    /* 通信判定結果のキャッシュ（同一URLの再判定を省略） */
    var blockResultCache = {};
    var blockResultCacheSize = 0;
    var BLOCK_RESULT_CACHE_MAX = 3000;

    /* fetchテスト用 */
    var fetchTestSession = null;   /* テスト専用リクエストの識別用（外部に公開しない） */
    var fetchTestRunning = false;

    /* 通常のブロックルールと例外ルールを独立変数で管理 */
    var easyListNetworkRules = [];
    var privacyNetworkRules = [];
    var easyListNetworkExceptions = [];
    var privacyNetworkExceptions = [];

    var networkBlockRules = [];
    var networkExceptionRules = [];

    var networkBlockBucket = createEmptyRuleBucket();
    var networkExceptionBucket = createEmptyRuleBucket();

    var SUPPORTED_RESOURCE_TYPES = [
        'script', 'image', 'stylesheet',
        'xmlhttprequest', 'subdocument',
        'font', 'media', 'object',
        'document', 'ping', 'other'
    ];

    var SUPPORTED_HTTP_METHODS = [
        'GET', 'POST', 'PUT', 'PATCH',
        'DELETE', 'HEAD', 'OPTIONS',
        'CONNECT', 'TRACE'
    ];

    var networkStats = {
        easyListParsed: 0,
        privacyParsed: 0,
        supported: 0,
        unsupported: 0,
        blocked: 0,
        exceptions: 0,
        checked: 0,
        fetchBlocked: 0,
        xhrBlocked: 0,
        elementBlocked: 0,
        beaconBlocked: 0
    };

    var networkRuleDiagnostics = {
        total: 0,
        categories: {},
        samples: {},
        maxSamplesPerCategory: 3
    };

    var lastDiagnosticText = '診断待ち...';
    var lastSelfDiagnosticText = '自己診断は未実行です。';
    var lastConditionTestText = '条件テストは未実行です。';
    var lastFetchTestText = 'fetchテストは未実行です。';

    var filterStatus = {
        domain: '全サイト共通',
        easyList: '未取得',
        privacy: '未取得',
        ruleStats: '未解析',
        appliedCss: '未適用',
        privacyCss: '未適用',
        siteCss: '未適用',
        elementCount: '未集計',
        network: '未解析'
    };

    function getCurrentHost() {
        try {
            return String(location.hostname || '').toLowerCase();
        } catch (e) {
            return '';
        }
    }

    /*
     * TLDワイルドカード（例: google.*）の判定。
     * 「ラベル境界でドメインに続く部分」が、もっともらしいTLDのときだけ一致とする。
     *   google.com / google.co.jp / google.com.br → 一致
     *   google.evil.com（evil.com はTLDではない） → 不一致
     */
    var ENTITY_SECOND_LEVEL = {
        co: 1, com: 1, net: 1, org: 1, ne: 1, or: 1, ac: 1, go: 1,
        gov: 1, edu: 1, ed: 1, gr: 1, lg: 1, ad: 1, mil: 1, ltd: 1,
        plc: 1, nom: 1, gen: 1, sch: 1
    };

    function isPlausibleTldPart(rest) {
        if (!rest) return false;

        var labels = rest.split('.');

        if (labels.length === 1) return labels[0].length > 0;

        if (labels.length === 2) {
            return ENTITY_SECOND_LEVEL[labels[0]] === 1 && labels[1].length === 2;
        }

        return false;
    }

    function hostMatchesEntityDomain(currentHost, base) {
        if (!currentHost || !base) return false;

        var padded = '.' + currentHost.toLowerCase();
        var needle = '.' + base.toLowerCase() + '.';
        var pos = padded.indexOf(needle);

        while (pos !== -1) {
            if (isPlausibleTldPart(padded.substring(pos + needle.length))) {
                return true;
            }

            pos = padded.indexOf(needle, pos + 1);
        }

        return false;
    }

    function hostMatchesDomain(currentHost, domain) {
        if (!currentHost || !domain) return false;

        if (domain.length > 2 && domain.slice(-2) === '.*') {
            return hostMatchesEntityDomain(currentHost, domain.slice(0, -2));
        }

        return currentHost === domain ||
            currentHost.slice(-(domain.length + 1)) === '.' + domain;
    }

    function detectDomain() {
        host = getCurrentHost();
        isGame8 = hostMatchesDomain(host, 'game8.jp');
        isGameWith = hostMatchesDomain(host, 'gamewith.jp');
        isTargetDomain = isGame8 || isGameWith;

        filterStatus.domain = isTargetDomain ?
            '全サイト共通＋専用フィルター' : '全サイト共通';
    }

    detectDomain();

    function addUnique(list, value) {
        if (value && list.indexOf(value) === -1) list.push(value);
    }

    function isPanelVisible() {
        var panel = document.getElementById(panelId);
        return !!(panel && panel.style.display !== 'none');
    }

    function setStatusText(id, value) {
        var element = document.getElementById(id);
        if (element) element.textContent = value;
    }

    function setPanelStatus(key, id, value) {
        filterStatus[key] = value;
        setStatusText(id, value);
    }

    function shortenDiagnosticText(value, maxLength) {
        value = String(value || '');
        return value.length > maxLength ?
            value.substring(0, maxLength) + '...' : value;
    }

    /* 未対応ルール診断 */

    function resetNetworkRuleDiagnostics() {
        networkRuleDiagnostics.total = 0;
        networkRuleDiagnostics.categories = {};
        networkRuleDiagnostics.samples = {};
    }

    function recordUnsupportedNetworkRule(category, line) {
        var d = networkRuleDiagnostics;

        d.total++;

        if (!d.categories[category]) d.categories[category] = 0;
        d.categories[category]++;

        if (!d.samples[category]) d.samples[category] = [];

        if (d.samples[category].length < d.maxSamplesPerCategory) {
            d.samples[category].push(
                shortenDiagnosticText(line, 180)
            );
        }
    }

    function classifyUnsupportedOption(option) {
        var name = String(option || '')
            .replace(/^~/, '')
            .split('=')[0]
            .toLowerCase();

        var advanced = [
            'redirect', 'redirect-rule', 'rewrite',
            'removeparam', 'csp', 'header', 'removeheader',
            'cookie', 'replace', 'json-prune',
            'permissions', 'popup', 'webrtc',
            'empty', 'mp4', 'hls'
        ];

        var conditions = [
            'to', 'denyallow', 'ipaddress',
            'sitekey', 'strict1p', 'strict3p'
        ];

        var resource = [
            'object-subrequest', 'websocket', 'ping',
            'elemhide', 'generichide', 'genericblock',
            'specifichide'
        ];

        if (name === 'domain') return 'ドメイン条件';
        if (advanced.indexOf(name) !== -1) return '高度な機能';
        if (conditions.indexOf(name) !== -1) return '通信条件';
        if (resource.indexOf(name) !== -1) return '通信種別・制御';

        return 'その他のオプション';
    }

    function getSiteSpecificSelectors() {
        var selectors = [];

        var common = [
            'ins.adsbygoogle',
            '[id^="google_ads"]',
            '[id*="div-gpt-ad"]',
            '[class*="adsbygoogle"]',
            '[data-ad-slot]',
            'iframe[src*="doubleclick.net"]',
            'iframe[src*="googlesyndication"]',
            'iframe[src*="adservice.google"]',
            '[class~="advertisement"]',
            '[class~="ad-banner"]',
            '[class~="ad_banner"]',
            '[class~="sticky-ad"]',
            '[class~="floating-ad"]',
            '[class~="overlay-ad"]',
            '[class~="interstitial-ad"]',
            '[class~="fullscreen-ad"]',
            '.pr-banner',
            '.pr_banner',
            '.sponsored',
            '.ad-box'
        ];

        if (!isTargetDomain) return selectors;

        var i;
        for (i = 0; i < common.length; i++) {
            addUnique(selectors, common[i]);
        }

        if (isGameWith) {
            addUnique(selectors, '[id*="ad_container"]');
            addUnique(selectors, '[class*="c-rectangle-ad-placeholder"]');
            addUnique(selectors, '[class*="c-rectangle-ad-wrap"]');
            addUnique(selectors, '[class*="c-sp-leaderboard-ad"]');
            addUnique(selectors, '.gdb-cta-banner-outer');
            addUnique(selectors, '[class~="floating-banner"]');
            addUnique(selectors, '.gtm-ga4-gdb-imp-event');
            addUnique(selectors, 'a.gdb-ad-footer-creative');
        }

        if (isGame8) {
            var game8 = [
                '[id*="ad-container"]',
                '[id*="ad_container"]',
                '[id^="google_ads_iframe_"]',
                '[class*="ad-wrapper"]',
                '[class*="ad-slot"]',
                '[class*="ad_slot"]',
                '[class*="ogy-ad"]',
                '[id*="ogy-ad"]',
                '[class~="ad-sticky"]',
                '[class~="ad-floating"]',
                '[class~="ad-bottom"]',
                '[class~="bottom-ad"]',
                '[class~="fixed-ad"]',
                '[class~="footer-ad"]',
                '[class~="ad-space"]',
                '[class~="ad-placeholder"]',
                '[id~="ad-slot"]',
                '[id~="ad-space"]',
                '[id~="ad-placeholder"]',
                '#ogy-ad-slot'
            ];

            for (i = 0; i < game8.length; i++) {
                addUnique(selectors, game8[i]);
            }
        }

        return selectors;
    }

    function installSiteStyle() {
        if (!isTargetDomain || !document.documentElement) return 0;

        var selectors = getSiteSpecificSelectors();
        activeSiteSelectors = selectors.slice(0);
        siteAppliedCount = selectors.length;

        if (managedStyles[siteStyleId]) {
            return siteAppliedCount;
        }

        if (!selectors.length) return 0;

        var siteRules = [];

        for (var si = 0; si < selectors.length; si++) {
            siteRules.push(
                selectors[si] + '{display:none !important;visibility:hidden !important;}'
            );
        }

        installManagedStyle(siteStyleId, siteRules);
        return selectors.length;
    }

    function isSafeContentContainer(element) {
        if (!element || element.nodeType !== 1) return false;

        var tag = String(element.tagName || '').toLowerCase();
        if (tag === 'body' || tag === 'html' || tag === 'main' || tag === 'article') {
            return true;
        }

        var name = '';
        if (typeof element.className === 'string') {
            name += ' ' + element.className;
        } else if (
            element.className &&
            typeof element.className.baseVal === 'string'
        ) {
            name += ' ' + element.className.baseVal;
        }
        name += ' ' + (element.id || '');

        return /(^|[\s_-])(main|article|content|entry|post|header|footer|nav|navigation|menu|sidebar|comment|comments)([\s_-]|$)/i
            .test(name);
    }

    function isAdContainer(element) {
        if (!element || element.nodeType !== 1) return false;
        if (isSafeContentContainer(element)) return false;

        var name = '';
        if (typeof element.className === 'string') {
            name += ' ' + element.className;
        } else if (
            element.className &&
            typeof element.className.baseVal === 'string'
        ) {
            name += ' ' + element.className.baseVal;
        }

        name += ' ' + (element.id || '');

        return /(^|[\s_-])(ad[-_]?slot|ad[-_]?space|ad[-_]?container|ad[-_]?banner|ad[-_]?box|ad[-_]?unit|ads[-_]?box|advert|advertisement|sponsored)([\s_-]|$)/i
            .test(name);
    }

    var adElementSelector =
        'ins.adsbygoogle,' +
        '[id^="google_ads"],' +
        '[id*="div-gpt-ad"],' +
        '[id*="ad_container"],' +
        '[id*="ad-container"],' +
        '[class*="adsbygoogle"],' +
        '[data-ad-slot],' +
        'iframe[src*="doubleclick.net"],' +
        'iframe[src*="googlesyndication"],' +
        'iframe[src*="adservice.google"],' +
        '.gtm-ga4-gdb-imp-event,' +
        'a.gdb-ad-footer-creative,' +
        '.pr-banner,.pr_banner,.ad-box,' +
        '[class~="advertisement"],' +
        '[class~="ad-banner"],' +
        '[class~="ad_banner"],' +
        '[class~="sticky-ad"],' +
        '[class~="floating-ad"],' +
        '[class~="floating-banner"],' +
        '[class~="ad-sticky"],' +
        '[class~="ad-floating"],' +
        '[class~="ad-bottom"],' +
        '[class~="bottom-ad"],' +
        '[class~="fixed-ad"],' +
        '[class~="footer-ad"],' +
        '#ogy-ad-slot';

    function hideAdParents(ad) {
        if (!ad || ad.nodeType !== 1) return;

        var parent = ad.parentElement;
        var j;

        for (j = 0; j < 3 && parent; j++) {
            if (isSafeContentContainer(parent)) {
                break;
            }

            if (isAdContainer(parent)) {
                if (parent.style.display !== 'none') {
                    parent.style.setProperty(
                        'display', 'none', 'important'
                    );
                }
                break;
            }
            parent = parent.parentElement;
        }
    }

    function cleanAdSpaceInNode(root) {
        if (!isTargetDomain || !root || root.nodeType !== 1) return;

        var matches = [];
        var i;

        try {
            if (root.matches && root.matches(adElementSelector)) {
                matches.push(root);
            }

            if (root.querySelectorAll) {
                var found = root.querySelectorAll(adElementSelector);
                for (i = 0; i < found.length; i++) matches.push(found[i]);
            }
        } catch (e) {
            return;
        }

        for (i = 0; i < matches.length; i++) {
            hideAdParents(matches[i]);
        }
    }

    function cleanAdSpaceInitial() {
        if (!isTargetDomain || !document.querySelectorAll) return;

        var ads;
        try {
            ads = document.querySelectorAll(adElementSelector);
        } catch (e) {
            return;
        }

        for (var i = 0; i < ads.length; i++) {
            hideAdParents(ads[i]);
        }
    }

    function applySiteFilters() {
        if (!isTargetDomain || siteFilterRunning) return;

        siteFilterRunning = true;
        try {
            installSiteStyle();
            cleanAdSpaceInitial();
        } finally {
            siteFilterRunning = false;
        }
    }

    function isDomainMatchedSimple(domainPart, currentHost) {
        if (!currentHost) return false;
        if (!domainPart) return true;

        var parts = domainPart.split(',');
        var hasPositive = false;
        var positiveMatched = false;
        var negativeMatched = false;

        for (var i = 0; i < parts.length; i++) {
            var domain = parts[i].replace(/^\s+|\s+$/g, '').toLowerCase();
            if (!domain) continue;

            var negative = domain.charAt(0) === '~';
            if (negative) domain = domain.substring(1);
            else hasPositive = true;

            if (domain && hostMatchesDomain(currentHost, domain)) {
                if (negative) negativeMatched = true;
                else positiveMatched = true;
            }
        }

        if (negativeMatched) return false;
        if (hasPositive && !positiveMatched) return false;
        return true;
    }

    function hasPositiveDomainMatch(domainPart, currentHost) {
        if (!domainPart) return false;

        var parts = domainPart.split(',');

        for (var i = 0; i < parts.length; i++) {
            var domain = parts[i].replace(/^\s+|\s+$/g, '').toLowerCase();
            if (!domain || domain.charAt(0) === '~') continue;
            if (hostMatchesDomain(currentHost, domain)) return true;
        }

        return false;
    }

    function isSafeSelector(selector) {
        if (!selector || typeof selector !== 'string') return false;
        if (selector.length > 100) return false;

        var unsafe = (
            selector.indexOf(':-abp-') !== -1 ||
            selector.indexOf(':contains(') !== -1 ||
            selector.indexOf(':matches-css:') !== -1 ||
            selector.indexOf(':matches-css(') !== -1 ||
            /:(?:-ext-[a-z-]+|has-text|matches-(?:media|path|attr|property)|xpath|style|remove|others|upward|nth-ancestor|min-text-length|watch-attr|if|if-not|not-has-text)\(/i.test(selector) ||
            selector.indexOf('{') !== -1 ||
            selector.indexOf('}') !== -1 ||
            selector.indexOf(';') !== -1 ||
            selector.indexOf('expression(') !== -1
        );

        if (unsafe) return false;

        /* :has() は実行環境が構文を解釈できる場合だけ許可する */
        if (selector.indexOf(':has(') !== -1) {
            return supportsSelectorSyntax(selector);
        }

        return true;
    }

    function supportsSelectorSyntax(selector) {
        try {
            return typeof CSS !== 'undefined' &&
                typeof CSS.supports === 'function' &&
                CSS.supports('selector(' + selector + ')');
        } catch (e) {
            return false;
        }
    }

    function getSelectorPriority(selector, isSpecific) {
        var value = String(selector || '').toLowerCase();
        var score = isSpecific ? 200 : 0;

        var strong = [
            'adsbygoogle', 'google_ads', 'div-gpt-ad',
            'doubleclick', 'googlesyndication', 'adservice',
            'ad-slot', 'ad_slot', 'adslot',
            'ad-container', 'ad_container',
            'advertisement', 'sponsored', 'sponsor',
            'outbrain', 'taboola', 'criteo',
            'adnxs', 'amazon-adsystem'
        ];

        var medium = [
            'advert', 'banner', 'sticky', 'floating',
            'overlay', 'interstitial', 'promoted',
            'adunit', 'ad-unit', 'ad_unit', 'adblock',
            'ad-box', 'ad_box', 'adbox',
            'ad-space', 'ad_space', 'adspace',
            'ad-footer', 'ad_footer', 'footer-ad', 'bottom-ad'
        ];

        var i;
        for (i = 0; i < strong.length; i++) {
            if (value.indexOf(strong[i]) !== -1) score += 80;
        }

        for (i = 0; i < medium.length; i++) {
            if (value.indexOf(medium[i]) !== -1) score += 25;
        }

        if (/(^|[^a-z])ads?([^a-z]|$)/i.test(value)) score += 15;

        /* 具体性の高いセレクタを優先 */
        if (value.indexOf('#') !== -1 || value.indexOf('[id') !== -1) score += 20;
        if (value.indexOf('.') !== -1 || value.indexOf('[class') !== -1) score += 12;
        if (value.indexOf('[') !== -1) score += 8;
        if (value.indexOf('iframe') !== -1) score += 15;

        /* 過剰に広いワイルドカードや単一タグ指定は少し下げる */
        if (value === '*' || value.indexOf('*=') !== -1) score -= 10;
        if (/^[a-z0-9-]+$/.test(value)) score -= 15;

        return score;
    }

    function sortSelectorsByPriority(selectors, isSpecific) {
        var items = [];
        var i;

        for (i = 0; i < selectors.length; i++) {
            items.push({
                selector: selectors[i],
                score: getSelectorPriority(selectors[i], isSpecific),
                order: i
            });
        }

        items.sort(function (a, b) {
            return b.score !== a.score ?
                b.score - a.score : a.order - b.order;
        });

        var result = [];
        for (i = 0; i < items.length; i++) {
            result.push(items[i].selector);
        }

        return result;
    }

    function finalizeCosmeticSelectors(
        exceptionMap,
        specificMap,
        generalMap,
        specificSelectors,
        generalSelectors,
        limit
    ) {
        var filteredSpecific = [];
        var filteredGeneral = [];
        var i;

        for (i = 0; i < specificSelectors.length; i++) {
            if (!exceptionMap['$' + specificSelectors[i]]) {
                filteredSpecific.push(specificSelectors[i]);
            }
        }

        for (i = 0; i < generalSelectors.length; i++) {
            if (!exceptionMap['$' + generalSelectors[i]]) {
                filteredGeneral.push(generalSelectors[i]);
            }
        }

        filteredSpecific = sortSelectorsByPriority(filteredSpecific, true);
        filteredGeneral = sortSelectorsByPriority(filteredGeneral, false);

        var selectors = [];
        for (i = 0; i < filteredSpecific.length && selectors.length < limit; i++) {
            addUnique(selectors, filteredSpecific[i]);
        }

        var specificCount = selectors.length;

        for (i = 0; i < filteredGeneral.length && selectors.length < limit; i++) {
            addUnique(selectors, filteredGeneral[i]);
        }

        return {
            selectors: selectors,
            specificCount: specificCount,
            generalCount: selectors.length - specificCount
        };
    }

    /* ===== CSS適用の管理 =====
     * 1) adoptedStyleSheets を優先（<style>要素のCSP制限・DOM書き換えの影響を受けにくい）
     * 2) 使えない環境では <style> 要素にフォールバック
     * 適用後に「ブラウザが実際に受け入れたルール数」を確認し、
     * 外された場合（<style>の削除、adoptedStyleSheetsの上書き）は再度取り付ける。
     */
    var managedStyles = {};
    var styleReattachCount = 0;
    var styleWatchTimer = null;
    var STYLE_WATCH_INTERVAL = 5000;

    function adoptedSheetsSupported() {
        try {
            return typeof CSSStyleSheet === 'function' &&
                typeof CSSStyleSheet.prototype.replaceSync === 'function' &&
                typeof document.adoptedStyleSheets !== 'undefined';
        } catch (e) {
            return false;
        }
    }

    function addAdoptedSheet(sheet) {
        var current = document.adoptedStyleSheets;

        if (Array.prototype.indexOf.call(current, sheet) !== -1) return true;

        /* FrozenArray の環境でも動くよう、新しい配列を代入する */
        document.adoptedStyleSheets = Array.prototype.slice.call(current).concat([sheet]);

        return Array.prototype.indexOf.call(document.adoptedStyleSheets, sheet) !== -1;
    }

    function removeAdoptedSheet(sheet) {
        try {
            var current = Array.prototype.slice.call(document.adoptedStyleSheets);
            var i = current.indexOf(sheet);

            if (i !== -1) {
                current.splice(i, 1);
                document.adoptedStyleSheets = current;
            }
        } catch (e) {}
    }

    function countStyleElementRules(style) {
        try {
            return style && style.sheet && style.sheet.cssRules ?
                style.sheet.cssRules.length : 0;
        } catch (e) {
            return 0;
        }
    }

    function removeManagedStyle(id) {
        var entry = managedStyles[id];

        delete managedStyles[id];

        if (entry) {
            if (entry.mode === 'adopted' && entry.sheet) {
                removeAdoptedSheet(entry.sheet);
            }

            if (entry.el && entry.el.parentNode) {
                try { entry.el.parentNode.removeChild(entry.el); } catch (e) {}
            }
        }

        /* 旧バージョンや他経路で残った同IDの要素も取り除く */
        try {
            var stale = document.getElementById(id);
            if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
        } catch (e) {}
    }

    function installManagedStyle(id, rules) {
        removeManagedStyle(id);

        var entry = {
            id: id,
            expected: rules.length,
            css: rules.join('\n'),
            mode: '',
            sheet: null,
            el: null,
            count: 0
        };

        if (adoptedSheetsSupported()) {
            try {
                var sheet = new CSSStyleSheet();
                sheet.replaceSync(entry.css);

                if (sheet.cssRules.length > 0 && addAdoptedSheet(sheet)) {
                    entry.mode = 'adopted';
                    entry.sheet = sheet;
                    entry.count = sheet.cssRules.length;
                }
            } catch (e) {}
        }

        if (!entry.mode) {
            try {
                var parent = document.head || document.documentElement || document.body;

                if (parent) {
                    var style = document.createElement('style');
                    style.id = id;
                    style.type = 'text/css';
                    style.textContent = entry.css;
                    parent.appendChild(style);

                    entry.mode = 'style';
                    entry.el = style;
                    entry.count = countStyleElementRules(style);
                }
            } catch (e) {}
        }

        if (entry.mode) managedStyles[id] = entry;

        return {
            count: entry.count,
            installed: !!entry.mode && entry.count > 0,
            mode: entry.mode
        };
    }

    /* ブラウザが実際にルールを受け入れ、文書に取り付いているか */
    function isManagedStyleEffective(id) {
        var entry = managedStyles[id];

        if (!entry || entry.count <= 0) return false;

        try {
            if (entry.mode === 'adopted') {
                return Array.prototype.indexOf.call(
                    document.adoptedStyleSheets, entry.sheet
                ) !== -1;
            }

            return !!entry.el &&
                entry.el.isConnected !== false &&
                !!entry.el.parentNode &&
                countStyleElementRules(entry.el) > 0;
        } catch (e) {
            return false;
        }
    }

    function describeManagedStyle(id) {
        var entry = managedStyles[id];

        if (!entry) return '未適用';

        if (entry.mode === 'adopted') {
            return 'adoptedStyleSheets' +
                (entry.count < entry.expected ?
                    '・' + (entry.expected - entry.count) + '件はブラウザが無効と判断' : '');
        }

        if (entry.count <= 0) {
            return '<style>・ルールが反映されていません（CSPで拒否された可能性）';
        }

        return '<style>' +
            (entry.count < entry.expected ?
                '・' + (entry.expected - entry.count) + '件はブラウザが無効と判断' : '');
    }

    /* 外された管理対象CSSを取り付け直す */
    function ensureManagedStylesAttached() {
        for (var id in managedStyles) {
            if (!Object.prototype.hasOwnProperty.call(managedStyles, id)) continue;

            var entry = managedStyles[id];

            try {
                if (entry.mode === 'adopted') {
                    if (Array.prototype.indexOf.call(
                        document.adoptedStyleSheets, entry.sheet
                    ) === -1) {
                        if (addAdoptedSheet(entry.sheet)) styleReattachCount++;
                    }
                } else if (entry.el && (entry.el.isConnected === false || !entry.el.parentNode)) {
                    var parent = document.head || document.documentElement || document.body;

                    if (parent) {
                        parent.appendChild(entry.el);
                        styleReattachCount++;
                    }
                }
            } catch (e) {}
        }
    }

    function applyCssRules(selectors, styleId, limit) {
        if (!selectors || !selectors.length) {
            return { count: 0, installed: false, selectors: [] };
        }

        try {
            if (!(document.head || document.documentElement || document.body)) {
                return { count: 0, installed: false, selectors: [] };
            }

            removeManagedStyle(styleId);

            var rules = [];
            var validSelectors = [];
            var selectorMap = {};

            for (var i = 0; i < selectors.length && rules.length < limit; i++) {
                var selector = selectors[i];
                if (!isSafeSelector(selector)) continue;
                if (selectorMap['$' + selector]) continue;

                selectorMap['$' + selector] = true;
                validSelectors.push(selector);
                rules.push(
                    selector +
                    '{display:none !important;visibility:hidden !important;}'
                );
            }

            if (!rules.length) {
                return { count: 0, installed: false, selectors: [] };
            }

            var applied = installManagedStyle(styleId, rules);

            return {
                count: applied.count,
                installed: applied.installed,
                selectors: validSelectors
            };
        } catch (e) {
            return { count: 0, installed: false, selectors: [] };
        }
    }

    function applyEasyListCss(selectors) {
        var result = applyCssRules(selectors, easyListStyleId, maxCssSelectors);
        activeSelectors = result.selectors;
        easyListAppliedCount = result.count;
        return result.count;
    }

    function applyPrivacyCss(selectors) {
        var result = applyCssRules(selectors, privacyStyleId, maxPrivacySelectors);
        activePrivacySelectors = result.selectors;
        privacyAppliedCount = result.count;
        return result.count;
    }

    function escapeRegex(value) {
        return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function convertNetworkPattern(pattern, matchCase) {
        if (!pattern || typeof pattern !== 'string') return null;

        var source = pattern;
        var prefix = '';
        var suffix = '';

        if (source.substring(0, 2) === '||') {
            source = source.substring(2);
            prefix = '^[a-z][a-z0-9+.-]*:\\/\\/(?:[^\\/?#]*\\.)?';
        } else if (source.charAt(0) === '|') {
            source = source.substring(1);
            prefix = '^';
        }

        if (source.charAt(source.length - 1) === '|') {
            source = source.substring(0, source.length - 1);
            suffix = '$';
        }

        var body = '';

        for (var i = 0; i < source.length; i++) {
            var ch = source.charAt(i);

            if (ch === '*') body += '.*';
            else if (ch === '^') body += '(?:[^a-zA-Z0-9_.%-]|$)';
            else body += escapeRegex(ch);
        }

        try {
            return new RegExp(prefix + body + suffix, matchCase ? '' : 'i');
        } catch (e) {
            return null;
        }
    }

    /*
     * 正規表現は初回判定時に作る（null=未作成 / false=作成不可）。
     * 作成済みが多すぎるとメモリを圧迫するため、上限を超えたら破棄して作り直す。
     */
    var compiledRegexRules = [];
    var RULE_REGEX_CACHE_MAX = 1500;

    function ensureNetworkRuleRegex(rule) {
        if (!rule) return null;

        if (rule.regex !== null && typeof rule.regex !== 'undefined') {
            return rule.regex || null;
        }

        if (compiledRegexRules.length >= RULE_REGEX_CACHE_MAX) {
            for (var i = 0; i < compiledRegexRules.length; i++) {
                compiledRegexRules[i].regex = null;
            }
            compiledRegexRules = [];
        }

        var compiled = convertNetworkPattern(rule.pattern, rule.matchCase);

        rule.regex = compiled || false;
        compiledRegexRules.push(rule);

        return compiled || null;
    }

    /* HTTPメソッド正規化 */

    function normalizeRequestMethod(method) {
        if (method === null || typeof method === 'undefined') {
            return 'GET';
        }

        try {
            method = String(method).trim().toUpperCase();
        } catch (e) {
            return 'GET';
        }

        return method || 'GET';
    }

    /* 通信種別の正規化（fetch / XHR 共通） */

    function normalizeResourceType(resourceType) {
        if (!resourceType || typeof resourceType !== 'string') {
            return 'xmlhttprequest';
        }

        var normalized = resourceType.trim().toLowerCase();

        if (normalized === 'xhr' || normalized === 'fetch') {
            return 'xmlhttprequest';
        }

        if (normalized === 'iframe' || normalized === 'frame') {
            return 'subdocument';
        }

        if (normalized === 'img') {
            return 'image';
        }

        if (normalized === 'css') {
            return 'stylesheet';
        }

        if (SUPPORTED_RESOURCE_TYPES.indexOf(normalized) !== -1) {
            return normalized;
        }

        return 'other';
    }

    function mapDestinationToResourceType(destination) {
        if (!destination || typeof destination !== 'string') {
            return 'xmlhttprequest';
        }

        var dest = destination.trim().toLowerCase();

        if (!dest) return 'xmlhttprequest';
        if (dest === 'script') return 'script';
        if (dest === 'style') return 'stylesheet';
        if (dest === 'image') return 'image';
        if (dest === 'font') return 'font';
        if (dest === 'audio' || dest === 'video' || dest === 'track') {
            return 'media';
        }
        if (dest === 'embed' || dest === 'object') return 'object';
        if (dest === 'iframe' || dest === 'frame') return 'subdocument';
        if (dest === 'document') return 'document';

        return 'other';
    }

    function inferResourceTypeFromFetch(input, init) {
        try {
            if (init && typeof init === 'object' && init.__macResourceType) {
                return normalizeResourceType(init.__macResourceType);
            }

            if (input && typeof input === 'object' && typeof input.destination === 'string') {
                return mapDestinationToResourceType(input.destination);
            }
        } catch (e) {}

        return 'xmlhttprequest';
    }

    function inferResourceTypeFromXhr(xhr) {
        try {
            if (xhr && xhr.__macResourceType) {
                return normalizeResourceType(xhr.__macResourceType);
            }
        } catch (e) {}

        return 'xmlhttprequest';
    }

    /* 通信オプション解析 */

    function parseNetworkOptions(optionText) {
        var result = {
            valid: true,
            unsupported: [],
            positiveTypes: [],
            negativeTypes: [],
            positiveMethods: [],
            negativeMethods: [],
            domains: null,
            thirdParty: null,
            matchCase: false
        };

        if (!optionText) return result;

        var options = optionText.split(',');

        for (var i = 0; i < options.length; i++) {
            var option = options[i].trim();
            if (!option) continue;

            var negative = option.charAt(0) === '~';
            if (negative) option = option.substring(1);

            var name = option;
            var value = '';

            if (option.indexOf('=') !== -1) {
                name = option.substring(0, option.indexOf('='));
                value = option.substring(option.indexOf('=') + 1);
            }

            name = name.toLowerCase();

            /* 別名の正規化 */
            if (name === 'xhr') name = 'xmlhttprequest';
            else if (name === 'css') name = 'stylesheet';
            else if (name === 'frame') name = 'subdocument';

            if (name === 'first-party' || name === '1p') {
                result.thirdParty = negative;
                continue;
            }

            if (SUPPORTED_RESOURCE_TYPES.indexOf(name) !== -1) {
                if (negative) addUnique(result.negativeTypes, name);
                else addUnique(result.positiveTypes, name);
                continue;
            }

            if (name === 'method' && value) {
                var methods = value.split('|');
                var methodList = [];
                var invalidMethod = false;

                for (var m = 0; m < methods.length; m++) {
                    var method = normalizeRequestMethod(methods[m]);

                    if (SUPPORTED_HTTP_METHODS.indexOf(method) === -1) {
                        invalidMethod = true;
                        break;
                    }

                    addUnique(methodList, method);
                }

                if (invalidMethod || !methodList.length) {
                    result.unsupported.push(option);
                } else {
                    var targetMethods = negative ?
                        result.negativeMethods : result.positiveMethods;

                    for (m = 0; m < methodList.length; m++) {
                        addUnique(targetMethods, methodList[m]);
                    }
                }

                continue;
            }

            if (name === 'domain' && value) {
                if (negative) {
                    result.unsupported.push(option);
                } else {
                    result.domains = value.split('|');
                }
                continue;
            }

            if (name === 'third-party' || name === '3p') {
                result.thirdParty = !negative;
                continue;
            }

            if (name === 'match-case') {
                result.matchCase = !negative;
                continue;
            }

            if (name === 'important' && !negative) {
                result.unsupported.push(option);
                continue;
            }

            result.unsupported.push(option);
        }

        if (result.unsupported.length) result.valid = false;
        return result;
    }

    function isNetworkDomainAllowed(domains, requestHost) {
        if (!domains || !domains.length) return true;

        var hasPositive = false;
        var positiveMatch = false;
        var negativeMatch = false;

        for (var i = 0; i < domains.length; i++) {
            var domain = String(domains[i]).trim().toLowerCase();
            if (!domain) continue;

            var negative = domain.charAt(0) === '~';
            if (negative) domain = domain.substring(1);
            else hasPositive = true;

            if (hostMatchesDomain(requestHost, domain)) {
                if (negative) negativeMatch = true;
                else positiveMatch = true;
            }
        }

        if (negativeMatch) return false;
        if (hasPositive && !positiveMatch) return false;
        return true;
    }

    function getNetworkRuleHostKey(pattern) {
        if (!pattern || pattern.substring(0, 2) !== '||') return '';

        var match = pattern.match(/^\|\|([a-z0-9.-]+)(?=[\^/*|:]|$)/i);
        if (!match || !match[1]) return '';

        var key = match[1].toLowerCase();

        if (
            key.charAt(0) === '.' ||
            key.charAt(key.length - 1) === '.' ||
            key.indexOf('..') !== -1
        ) return '';

        /*
         * ホスト名の直後が「ラベル境界で終わらない」ルールは索引化しない。
         *  - '*' が続く（例: ||ad*.example.com^ は ad1.example.com にも一致）
         *  - 終端記号なしでパターンが終わる（例: ||example.com は
         *    example.community にも一致する）
         * これらは索引のキー（ホストの接尾ラベル列）では検索できないため
         * generic 扱いにして取りこぼしを防ぐ。
         */
        var next = pattern.charAt(2 + key.length);
        if (next === '' || next === '*') return '';

        return key;
    }

    function parseNetworkRuleLine(line, originalLine, sourceName, result) {
        var exception = false;

        if (line.substring(0, 2) === '@@') {
            exception = true;
            line = line.substring(2);
        }

        var optionIndex = line.lastIndexOf('$');
        var pattern = optionIndex !== -1 ?
            line.substring(0, optionIndex) : line;
        var optionText = optionIndex !== -1 ?
            line.substring(optionIndex + 1) : '';

        if (!pattern) {
            result.unsupported++;
            recordUnsupportedNetworkRule('パターン不正', originalLine);
            return;
        }

        var options = parseNetworkOptions(optionText);

        if (!options.valid) {
            result.unsupported++;

            for (var j = 0; j < options.unsupported.length; j++) {
                var category = classifyUnsupportedOption(
                    options.unsupported[j]
                );

                recordUnsupportedNetworkRule(category, originalLine);

                if (!result.unsupportedCategories[category]) {
                    result.unsupportedCategories[category] = 0;
                }

                result.unsupportedCategories[category]++;
            }

            return;
        }

        /* 空配列を大量に保持しないよう、空のときは null にする */
        var rule = {
            pattern: pattern,
            regex: null,
            positiveTypes: options.positiveTypes.length ? options.positiveTypes : null,
            negativeTypes: options.negativeTypes.length ? options.negativeTypes : null,
            positiveMethods: options.positiveMethods.length ? options.positiveMethods : null,
            negativeMethods: options.negativeMethods.length ? options.negativeMethods : null,
            domains: options.domains,
            thirdParty: options.thirdParty,
            matchCase: options.matchCase,
            hostKey: getNetworkRuleHostKey(pattern)
        };

        result.parsed++;

        if (exception) {
            result.exceptions++;
            result.exceptionRules.push(rule);
        } else {
            result.supported++;
            result.rules.push(rule);
        }
    }

    /* コスメティック＋通信ルールを1パスで解析 */

    function createBundleState(text, sourceName, targetHost, cssLimit) {
        var state = {
            sourceName: sourceName,
            targetHost: targetHost,
            cssLimit: cssLimit,
            cosmetic: {
                cssCount: 0,
                matchedCssCount: 0,
                exceptionCount: 0,
                matchedExceptionCount: 0,
                specificCount: 0,
                generalCount: 0,
                selectors: []
            },
            network: {
                parsed: 0,
                supported: 0,
                unsupported: 0,
                exceptions: 0,
                rules: [],
                exceptionRules: [],
                unsupportedCategories: {}
            },
            lines: [],
            index: 0,
            exceptionMap: {},
            specificMap: {},
            generalMap: {},
            specificSelectors: [],
            generalSelectors: []
        };

        if (typeof text === 'string' && text.length) {
            state.lines = text.split(/\r?\n/);
        }

        return state;
    }

    function processBundleLine(state, rawLine) {
        var cosmetic = state.cosmetic;
        var line = String(rawLine).trim();
        var markerIndex, domainPart, selectorPart;

        if (!line || line.charAt(0) === '!' || line.charAt(0) === '[') {
            return;
        }

        markerIndex = line.indexOf('#@#');
        if (markerIndex !== -1) {
            cosmetic.exceptionCount++;
            domainPart = line.substring(0, markerIndex);
            selectorPart = line.substring(markerIndex + 3).trim();

            if (selectorPart && isDomainMatchedSimple(domainPart, state.targetHost)) {
                state.exceptionMap['$' + selectorPart] = true;
                cosmetic.matchedExceptionCount++;
            }
            return;
        }

        markerIndex = line.indexOf('##');
        if (markerIndex !== -1) {
            cosmetic.cssCount++;
            domainPart = line.substring(0, markerIndex);
            selectorPart = line.substring(markerIndex + 2).trim();

            if (selectorPart && isDomainMatchedSimple(domainPart, state.targetHost)) {
                cosmetic.matchedCssCount++;
                if (isSafeSelector(selectorPart)) {
                    if (hasPositiveDomainMatch(domainPart, state.targetHost)) {
                        if (!state.specificMap['$' + selectorPart]) {
                            state.specificMap['$' + selectorPart] = true;
                            state.specificSelectors.push(selectorPart);
                        }
                    } else if (!state.generalMap['$' + selectorPart]) {
                        state.generalMap['$' + selectorPart] = true;
                        state.generalSelectors.push(selectorPart);
                    }
                }
            }
            return;
        }

        if (
            line.indexOf('#?#') !== -1 ||
            line.indexOf('#$#') !== -1
        ) {
            return;
        }

        parseNetworkRuleLine(line, line, state.sourceName, state.network);
    }

    function finishBundle(state) {
        var finalized = finalizeCosmeticSelectors(
            state.exceptionMap,
            state.specificMap,
            state.generalMap,
            state.specificSelectors,
            state.generalSelectors,
            state.cssLimit
        );

        state.cosmetic.selectors = finalized.selectors;
        state.cosmetic.specificCount = finalized.specificCount;
        state.cosmetic.generalCount = finalized.generalCount;

        return {
            cosmetic: state.cosmetic,
            network: state.network
        };
    }

    /* 同期版（テスト・小規模解析用） */
    function parseFilterListBundle(text, sourceName, targetHost, cssLimit) {
        var state = createBundleState(text, sourceName, targetHost, cssLimit);

        for (var i = 0; i < state.lines.length; i++) {
            processBundleLine(state, state.lines[i]);
        }

        return finishBundle(state);
    }

    /*
     * 分割版：一定時間ごとに処理を手放し、ページ描画・操作を止めない。
     * callback(bundle, error)
     */
    var BUNDLE_CHUNK_MS = 12;
    var BUNDLE_CHUNK_GAP = 4;

    function parseFilterListBundleAsync(text, sourceName, targetHost, cssLimit, callback) {
        var state = null;
        var setupError = null;

        try {
            state = createBundleState(text, sourceName, targetHost, cssLimit);
        } catch (e) {
            setupError = e;
        }

        if (!state) {
            callback(null, setupError);
            return;
        }

        function step() {
            var started = new Date().getTime();
            var result = null;
            var error = null;
            var finished = false;

            try {
                var lines = state.lines;

                while (state.index < lines.length) {
                    processBundleLine(state, lines[state.index++]);

                    if (
                        (state.index & 255) === 0 &&
                        new Date().getTime() - started > BUNDLE_CHUNK_MS
                    ) {
                        break;
                    }
                }

                if (state.index >= lines.length) {
                    result = finishBundle(state);
                    finished = true;
                }
            } catch (e) {
                error = e;
                finished = true;
            }

            if (!finished) {
                setTimeout(step, BUNDLE_CHUNK_GAP);
                return;
            }

            callback(result, error);
        }

        setTimeout(step, 0);
    }

    function parseNetworkRules(text, sourceName) {
        return parseFilterListBundle(text, sourceName, getCurrentHost(), 0).network;
    }

    function resolveRequestUrl(value) {
        if (value === null || typeof value === 'undefined') return '';

        var raw;
        try {
            raw = String(value);
        } catch (e) {
            return '';
        }

        if (!raw) return '';

        try {
            if (typeof URL === 'function') {
                return new URL(raw, location.href).href;
            }
        } catch (e) {}

        try {
            var anchor = document.createElement('a');
            anchor.href = raw;
            return anchor.href || raw;
        } catch (e) {
            return raw;
        }
    }

    function getHostFromUrl(url) {
        if (!url) return '';

        try {
            if (typeof URL === 'function') {
                return new URL(url, location.href).hostname.toLowerCase();
            }
        } catch (e) {}

        try {
            var anchor = document.createElement('a');
            anchor.href = url;
            return String(anchor.hostname || '').toLowerCase();
        } catch (e) {
            return '';
        }
    }

    /*
     * サイト単位（eTLD+1 の簡易版）の判定。
     * co.jp / ne.jp などの2階層サフィックスや、github.io のような
     * 共有ホスティングのサフィックスを考慮する。
     * 完全な Public Suffix List ではないため、未知のサフィックスは
     * 末尾2ラベルで判定する。
     */
    var SECOND_LEVEL_LABELS = {
        co: 1, com: 1, net: 1, org: 1, ne: 1, or: 1, ac: 1, go: 1,
        gov: 1, edu: 1, ed: 1, gr: 1, lg: 1, ad: 1, mil: 1, ltd: 1,
        plc: 1, nom: 1, gen: 1, sch: 1
    };

    var SHARED_HOSTING_SUFFIXES = {
        'github.io': 1, 'gitlab.io': 1, 'blogspot.com': 1,
        'herokuapp.com': 1, 'appspot.com': 1, 'cloudfront.net': 1,
        'amazonaws.com': 1, 'netlify.app': 1, 'vercel.app': 1,
        'pages.dev': 1, 'workers.dev': 1, 'web.app': 1,
        'firebaseapp.com': 1, 'azurewebsites.net': 1,
        'fc2.com': 1, 'hatenablog.com': 1, 'livedoor.jp': 1
    };

    function getSiteKey(hostname) {
        hostname = String(hostname || '').toLowerCase();
        if (!hostname) return '';

        /* IPv6 / IPv4 はそのまま */
        if (hostname.indexOf(':') !== -1) return hostname;
        if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return hostname;

        var parts = hostname.split('.');
        var n = parts.length;

        if (n <= 2) return hostname;

        var lastTwo = parts[n - 2] + '.' + parts[n - 1];

        if (SHARED_HOSTING_SUFFIXES[lastTwo] === 1) {
            return parts.slice(n - 3).join('.');
        }

        if (parts[n - 1].length === 2 && SECOND_LEVEL_LABELS[parts[n - 2]] === 1) {
            return parts.slice(n - 3).join('.');
        }

        return lastTwo;
    }

    function isThirdPartyRequest(requestHost) {
        var initiatorHost = host || getCurrentHost();

        if (!requestHost || !initiatorHost) return false;
        if (requestHost === initiatorHost) return false;

        return getSiteKey(requestHost) !== getSiteKey(initiatorHost);
    }

    function isResourceTypeAllowed(rule, resourceType) {
        var normalizedType = normalizeResourceType(resourceType);
        var positive = rule.positiveTypes || [];
        var negative = rule.negativeTypes || [];

        if (negative.indexOf(normalizedType) !== -1) return false;
        if (positive.length && positive.indexOf(normalizedType) === -1) return false;

        return true;
    }

    function isRequestMethodAllowed(rule, requestMethod) {
        var positive = rule.positiveMethods || [];
        var negative = rule.negativeMethods || [];

        requestMethod = normalizeRequestMethod(requestMethod);

        if (negative.indexOf(requestMethod) !== -1) return false;
        if (positive.length && positive.indexOf(requestMethod) === -1) {
            return false;
        }

        return true;
    }

    function doesNetworkRuleMatch(
        rule,
        requestUrl,
        requestHost,
        resourceType,
        requestMethod
    ) {
        if (!rule || !requestUrl) return false;
        if (!isResourceTypeAllowed(rule, resourceType)) return false;
        if (!isRequestMethodAllowed(rule, requestMethod)) return false;

        /* domain条件は通信先ではなくページ側のホストで判定 */
        if (!isNetworkDomainAllowed(rule.domains, host)) return false;

        if (rule.thirdParty !== null) {
            if (isThirdPartyRequest(requestHost) !== rule.thirdParty) {
                return false;
            }
        }

        var compiledRegex = ensureNetworkRuleRegex(rule);
        if (!compiledRegex) return false;

        try {
            return compiledRegex.test(requestUrl);
        } catch (e) {
            return false;
        }
    }

    /*
     * POST条件・除外ドメイン条件テスト
     * 実際の通信は発生させず、内部判定関数を検証する
     */

    function runConditionTests() {
        var lines = [];
        var passed = 0;
        var failed = 0;
        var originalHost = host;

        function test(name, actual, expected) {
            var ok = actual === expected;

            if (ok) passed++;
            else failed++;

            lines.push(
                '[' + (ok ? '正常' : '異常') + '] ' + name +
                ' / 期待値=' + expected +
                ' / 結果=' + actual
            );
        }

        function makeTestRule(options) {
            return {
                regex: /test-endpoint/,
                positiveTypes: options.positiveTypes || [],
                negativeTypes: options.negativeTypes || [],
                positiveMethods: options.positiveMethods || [],
                negativeMethods: options.negativeMethods || [],
                domains: options.domains || null,
                thirdParty: null
            };
        }

        function matchAtHost(rule, testHost, method) {
            host = testHost;

            return doesNetworkRuleMatch(
                rule,
                'https://ads.example.net/test-endpoint',
                'ads.example.net',
                'xmlhttprequest',
                method
            );
        }

        lines.push('MyAdCleaner v' + VERSION);
        lines.push('POST・除外ドメイン条件テスト');
        lines.push('実行日時：' + new Date().toLocaleString());
        lines.push('実際の通信：なし');
        lines.push('');

        try {
            var parsedPost = parseNetworkOptions('method=POST');

            test(
                'method=POST の解析',
                parsedPost.valid &&
                    parsedPost.positiveMethods.indexOf('POST') !== -1,
                true
            );

            var parsedGet = parseNetworkOptions('method=GET');

            test(
                'method=GET の解析',
                parsedGet.valid &&
                    parsedGet.positiveMethods.indexOf('GET') !== -1,
                true
            );

            var parsedNotGet = parseNetworkOptions('~method=GET');

            test(
                '~method=GET の解析',
                parsedNotGet.valid &&
                    parsedNotGet.negativeMethods.indexOf('GET') !== -1,
                true
            );

            var parsedDomain = parseNetworkOptions(
                'domain=example.com|~sub.example.com'
            );

            test(
                'domain正負混在条件の解析',
                parsedDomain.valid &&
                    parsedDomain.domains &&
                    parsedDomain.domains.length === 2,
                true
            );

            lines.push('');
            lines.push('------------------------------');
            lines.push('HTTPメソッド判定テスト');

            var postRule = makeTestRule(parsedPost);
            var getRule = makeTestRule(parsedGet);
            var notGetRule = makeTestRule(parsedNotGet);

            test(
                'method=POST / POST',
                matchAtHost(postRule, 'example.com', 'POST'),
                true
            );

            test(
                'method=POST / GET',
                matchAtHost(postRule, 'example.com', 'GET'),
                false
            );

            test(
                'method=GET / GET',
                matchAtHost(getRule, 'example.com', 'GET'),
                true
            );

            test(
                'method=GET / POST',
                matchAtHost(getRule, 'example.com', 'POST'),
                false
            );

            test(
                '~method=GET / GET',
                matchAtHost(notGetRule, 'example.com', 'GET'),
                false
            );

            test(
                '~method=GET / POST',
                matchAtHost(notGetRule, 'example.com', 'POST'),
                true
            );

            test(
                'POST小文字の正規化',
                matchAtHost(postRule, 'example.com', 'post'),
                true
            );

            lines.push('');
            lines.push('------------------------------');
            lines.push('ドメイン条件判定テスト');

            var domainRule = makeTestRule(parsedDomain);

            test(
                'example.com / 対象',
                matchAtHost(domainRule, 'example.com', 'GET'),
                true
            );

            test(
                'www.example.com / サブドメイン対象',
                matchAtHost(domainRule, 'www.example.com', 'GET'),
                true
            );

            test(
                'sub.example.com / 除外',
                matchAtHost(domainRule, 'sub.example.com', 'GET'),
                false
            );

            test(
                'www.sub.example.com / 除外サブドメイン',
                matchAtHost(domainRule, 'www.sub.example.com', 'GET'),
                false
            );

            test(
                'other.com / 対象外',
                matchAtHost(domainRule, 'other.com', 'GET'),
                false
            );

            lines.push('');
            lines.push('------------------------------');
            lines.push('ドメイン境界判定テスト');

            test(
                'example.com.evil.com / 誤一致しない',
                isNetworkDomainAllowed(
                    ['example.com', '~sub.example.com'],
                    'example.com.evil.com'
                ),
                false
            );

            test(
                'notexample.com / 誤一致しない',
                isNetworkDomainAllowed(
                    ['example.com', '~sub.example.com'],
                    'notexample.com'
                ),
                false
            );

            test(
                '別ドメイン / 条件なしなら許可',
                isNetworkDomainAllowed(null, 'other.com'),
                true
            );
        } catch (e) {
            failed++;
            lines.push('[異常] テスト実行中に例外が発生しました：' + String(e));
        } finally {
            host = originalHost;
        }

        lines.push('');
        lines.push('------------------------------');
        lines.push('テスト結果');
        lines.push('正常：' + passed);
        lines.push('異常：' + failed);
        lines.push('------------------------------');

        lines.push(
            failed === 0 ?
                '総合結果：すべての条件テストに合格しました。' :
                '総合結果：異常があります。'
        );

        lines.push('');
        lines.push('注意：このテストは内部の条件解析・判定処理を検証します。');
        lines.push('実際のfetch／XHR通信の遮断動作は検証していません。');
        lines.push('ドメイン条件は通信先ではなくページ側ホストを対象にします。');

        lastConditionTestText = lines.join('\n');

        var output = document.getElementById(
            'mac-condition-test-details'
        );

        if (output) {
            output.value = lastConditionTestText;
        }

        var status = document.getElementById(
            'mac-condition-test-status'
        );

        if (status) {
            status.textContent =
                '正常 ' + passed + ' / 異常 ' + failed;

            status.style.color =
                failed === 0 ? '#8be28b' : '#ff7777';
        }
    }

    function copyConditionTestText() {
        copyText(
            lastConditionTestText || '条件テスト結果はありません。',
            'mac-condition-test-details',
            'mac-condition-test-copy-status'
        );
    }

    /*
     * fetchフックテスト
     *
     * 実際に window.fetch を呼び出す。
     * 遮断判定になった場合は通常の遮断処理で拒否される。
     * 許可判定になった場合はテスト専用応答を返し、
     * nativeFetchには到達させない。
     */

    function runFetchHookTests() {
        if (fetchTestRunning) return;

        var lines = [];
        var passed = 0;
        var failed = 0;

        if (!fetchHookInstalled || typeof window.fetch !== 'function') {
            lastFetchTestText =
                'fetchフックが利用できないため、テストを実行できません。';

            var unavailableOutput = document.getElementById(
                'mac-fetch-test-details'
            );

            if (unavailableOutput) {
                unavailableOutput.value = lastFetchTestText;
            }

            setStatusText(
                'mac-fetch-test-status',
                '実行不可：fetchフックが未導入です'
            );
            return;
        }

        fetchTestRunning = true;

        var runButton = document.getElementById('mac-fetch-test-run');
        if (runButton) {
            runButton.disabled = true;
            runButton.textContent = 'テスト実行中...';
        }

        setStatusText('mac-fetch-test-status', 'テスト実行中...');

        /*
         * テストは専用のルールセットとセッション印で完結させる。
         * 通常ページのルール・索引・統計・fetch通信には一切触れない。
         */
        fetchTestSession = { ruleSet: null };

        var testUrl = 'https://fetch-test.invalid/mac-test';
        var restored = false;

        lines.push('MyAdCleaner v' + VERSION);
        lines.push('fetch通信遮断テスト');
        lines.push('実行日時：' + new Date().toLocaleString());
        lines.push('テストURL：' + testUrl);
        lines.push('実際の外部通信：なし');
        lines.push('');

        function restoreTestState() {
            if (restored) return;
            restored = true;

            fetchTestSession = null;
        }

        function setTestRule(method) {
            var parsed = parseNetworkRules(
                '||fetch-test.invalid/mac-test^$xmlhttprequest,method=' +
                method,
                'fetch-test'
            );

            if (!parsed.rules || parsed.rules.length !== 1) {
                throw new Error(
                    method + '用のテストルールを作成できませんでした。'
                );
            }

            if (fetchTestSession) {
                fetchTestSession.ruleSet = {
                    block: buildRuleBucket(parsed.rules),
                    exception: buildRuleBucket([])
                };
            }
        }

        function runOneTest(name, method, expectedBlocked) {
            return new Promise(function (resolve, reject) {
                var requestPromise;

                try {
                    requestPromise = window.fetch(testUrl, {
                        method: method,
                        __macFetchTest: fetchTestSession
                    });
                } catch (e) {
                    reject(e);
                    return;
                }

                if (!requestPromise ||
                    typeof requestPromise.then !== 'function') {
                    reject(new Error('fetchがPromiseを返しませんでした。'));
                    return;
                }

                requestPromise.then(function (response) {
                    var allowed =
                        response &&
                        response.__macFetchTestAllowed === true;

                    var ok = !expectedBlocked && allowed;

                    if (ok) passed++;
                    else failed++;

                    lines.push(
                        '[' + (ok ? '正常' : '異常') + '] ' + name +
                        ' / 結果=' +
                        (allowed ? '許可' : '想定外')
                    );

                    resolve();
                }).catch(function (error) {
                    var message = '';

                    try {
                        message = String(error && error.message || error);
                    } catch (e) {}

                    var blockedByFilter =
                        message.indexOf(
                            'MyAdCleaner: blocked by filter'
                        ) !== -1;

                    var ok = expectedBlocked && blockedByFilter;

                    if (ok) passed++;
                    else failed++;

                    lines.push(
                        '[' + (ok ? '正常' : '異常') + '] ' + name +
                        ' / 結果=' +
                        (blockedByFilter ? '遮断' : '想定外の拒否')
                    );

                    resolve();
                });
            });
        }

        function finishTest() {
            lines.push('');
            lines.push('------------------------------');
            lines.push('テスト結果');
            lines.push('正常：' + passed);
            lines.push('異常：' + failed);
            lines.push('------------------------------');

            lines.push(
                failed === 0 ?
                    '総合結果：すべてのfetchテストに合格しました。' :
                    '総合結果：異常があります。'
            );

            lines.push('');
            lines.push('許可された通信はテスト用応答に置き換えています。');
            lines.push('実際の外部サーバーへの通信は行っていません。');
            lines.push('通常ページのルール・通信・統計には影響していません。');

            restoreTestState();

            lastFetchTestText = lines.join('\n');

            var output = document.getElementById(
                'mac-fetch-test-details'
            );

            if (output) {
                output.value = lastFetchTestText;
            }

            var status = document.getElementById(
                'mac-fetch-test-status'
            );

            if (status) {
                status.textContent =
                    '正常 ' + passed + ' / 異常 ' + failed;

                status.style.color =
                    failed === 0 ? '#8be28b' : '#ff7777';
            }

            fetchTestRunning = false;

            if (runButton) {
                runButton.disabled = false;
                runButton.textContent = 'fetchテストを実行';
            }
        }

        var testPromise = Promise.resolve();

        testPromise = testPromise.then(function () {
            lines.push('------------------------------');
            lines.push('POSTルールのテスト');

            setTestRule('POST');

            return runOneTest(
                'POSTルール / POSTリクエスト',
                'POST',
                true
            );
        });

        testPromise = testPromise.then(function () {
            return runOneTest(
                'POSTルール / GETリクエスト',
                'GET',
                false
            );
        });

        testPromise = testPromise.then(function () {
            lines.push('');
            lines.push('------------------------------');
            lines.push('GETルールのテスト');

            setTestRule('GET');

            return runOneTest(
                'GETルール / GETリクエスト',
                'GET',
                true
            );
        });

        testPromise = testPromise.then(function () {
            return runOneTest(
                'GETルール / POSTリクエスト',
                'POST',
                false
            );
        });

        testPromise.then(function () {
            finishTest();
        }).catch(function (error) {
            lines.push('');
            lines.push('[異常] テスト実行中に例外が発生しました。');
            lines.push(String(error));

            failed++;

            lines.push('正常：' + passed);
            lines.push('異常：' + failed);

            restoreTestState();

            lastFetchTestText = lines.join('\n');

            var output = document.getElementById(
                'mac-fetch-test-details'
            );

            if (output) {
                output.value = lastFetchTestText;
            }

            setStatusText(
                'mac-fetch-test-status',
                'テスト実行エラー'
            );

            fetchTestRunning = false;

            if (runButton) {
                runButton.disabled = false;
                runButton.textContent = 'fetchテストを実行';
            }
        });
    }

    function copyFetchTestText() {
        copyText(
            lastFetchTestText || 'fetchテスト結果はありません。',
            'mac-fetch-test-details',
            'mac-fetch-test-copy-status'
        );
    }

    /* ===== ルール索引（ホスト索引 + トークン索引 + 残余） =====
     * 1. hostIndex  : ||host^ 形式のルールをホストの接尾ラベルで検索
     * 2. tokenIndex : パターン中の「境界が確定した英数字トークン」で検索
     * 3. residual   : 上記で索引化できないルール（全件走査）
     * 索引は候補を絞るだけで、最終判定は必ず正規表現で行う。
     */

    function createEmptyRuleBucket() {
        return { hostIndex: {}, tokenIndex: {}, residual: [] };
    }

    /*
     * パターン中で、URL側でも必ず「英数字の連続の全体」として現れるトークンだけを返す。
     * 前後が '*'・パターン端（アンカー無し）に接するものは、URL上で
     * 前後に英数字が続き得るため除外する。
     */
    function extractSafeTokens(pattern) {
        var lower = String(pattern || '').toLowerCase();
        var re = /[a-z0-9]+/g;
        var tokens = [];
        var m, start, end, prev, next;

        while ((m = re.exec(lower)) !== null) {
            start = m.index;
            end = start + m[0].length;
            prev = start > 0 ? lower.charAt(start - 1) : '';
            next = end < lower.length ? lower.charAt(end) : '';

            if (prev === '' || prev === '*') continue;
            if (next === '' || next === '*') continue;
            if (m[0].length < 2) continue;

            tokens.push(m[0]);
        }

        return tokens;
    }

    function tokenizeUrl(url) {
        var found = String(url || '').toLowerCase().match(/[a-z0-9]+/g);
        if (!found) return [];

        var seen = {};
        var result = [];

        for (var i = 0; i < found.length; i++) {
            if (!seen['$' + found[i]]) {
                seen['$' + found[i]] = true;
                result.push(found[i]);
            }
        }

        return result;
    }

    function buildRuleBucket(rules) {
        var bucket = createEmptyRuleBucket();
        var pending = [];
        var frequency = {};
        var i, j, rule, tokens, key;

        for (i = 0; i < rules.length; i++) {
            rule = rules[i];

            if (rule.hostKey) {
                if (!Object.prototype.hasOwnProperty.call(bucket.hostIndex, rule.hostKey)) {
                    bucket.hostIndex[rule.hostKey] = [];
                }
                bucket.hostIndex[rule.hostKey].push(rule);
                continue;
            }

            tokens = extractSafeTokens(rule.pattern);

            if (!tokens.length) {
                bucket.residual.push(rule);
                continue;
            }

            pending.push({ rule: rule, tokens: tokens });

            for (j = 0; j < tokens.length; j++) {
                key = '$' + tokens[j];
                frequency[key] = (frequency[key] || 0) + 1;
            }
        }

        /* 出現頻度が最も低いトークンをキーにして、バケットの偏りを防ぐ */
        for (i = 0; i < pending.length; i++) {
            tokens = pending[i].tokens;

            var best = tokens[0];
            var bestScore = frequency['$' + best];

            for (j = 1; j < tokens.length; j++) {
                var score = frequency['$' + tokens[j]];

                if (
                    score < bestScore ||
                    (score === bestScore && tokens[j].length > best.length)
                ) {
                    best = tokens[j];
                    bestScore = score;
                }
            }

            key = '$' + best;

            if (!Object.prototype.hasOwnProperty.call(bucket.tokenIndex, key)) {
                bucket.tokenIndex[key] = [];
            }

            bucket.tokenIndex[key].push(pending[i].rule);
        }

        return bucket;
    }

    function rebuildNetworkRuleIndex() {
        clearBlockResultCache();
        elementCheckEpoch++;

        networkBlockBucket = buildRuleBucket(networkBlockRules);
        networkExceptionBucket = buildRuleBucket(networkExceptionRules);
    }

    function clearBlockResultCache() {
        blockResultCache = {};
        blockResultCacheSize = 0;
    }

    function findMatchingRule(bucket, requestUrl, requestHost, requestTokens, resourceType, requestMethod) {
        if (!bucket) return null;

        var i, j, key, rules;
        var hasOwn = Object.prototype.hasOwnProperty;

        /* 1. ホスト索引 */
        var parts = requestHost.toLowerCase().split('.');

        for (i = 0; i < parts.length; i++) {
            key = parts.slice(i).join('.');

            if (!hasOwn.call(bucket.hostIndex, key)) continue;

            rules = bucket.hostIndex[key];

            for (j = 0; j < rules.length; j++) {
                if (doesNetworkRuleMatch(
                    rules[j], requestUrl, requestHost,
                    resourceType, requestMethod
                )) {
                    return rules[j];
                }
            }
        }

        /* 2. トークン索引 */
        for (i = 0; i < requestTokens.length; i++) {
            key = '$' + requestTokens[i];

            if (!hasOwn.call(bucket.tokenIndex, key)) continue;

            rules = bucket.tokenIndex[key];

            for (j = 0; j < rules.length; j++) {
                if (doesNetworkRuleMatch(
                    rules[j], requestUrl, requestHost,
                    resourceType, requestMethod
                )) {
                    return rules[j];
                }
            }
        }

        /* 3. 残余ルール */
        rules = bucket.residual;

        for (j = 0; j < rules.length; j++) {
            if (doesNetworkRuleMatch(
                rules[j], requestUrl, requestHost,
                resourceType, requestMethod
            )) {
                return rules[j];
            }
        }

        return null;
    }

    function evaluateBlockDecision(blockBucket, exceptionBucket, requestUrl, requestHost, resourceType, requestMethod, countStats) {
        var tokens = tokenizeUrl(requestUrl);

        /* ブロックルールに一致しなければ、例外を調べる必要はない */
        var blockRule = findMatchingRule(
            blockBucket, requestUrl, requestHost,
            tokens, resourceType, requestMethod
        );

        if (!blockRule) return false;

        /* 一致した場合のみ例外ルールを評価（例外が優先） */
        var exceptionRule = findMatchingRule(
            exceptionBucket, requestUrl, requestHost,
            tokens, resourceType, requestMethod
        );

        if (exceptionRule) {
            if (countStats) networkStats.exceptions++;
            return false;
        }

        if (countStats) networkStats.blocked++;
        return true;
    }

    /* テスト用：指定ルールセットだけで判定する（統計・キャッシュ・通常ルールを使わない） */
    function shouldBlockRequestWithRuleSet(requestUrl, resourceType, requestMethod, ruleSet) {
        if (!requestUrl || !ruleSet) return false;

        var requestHost = getHostFromUrl(requestUrl);
        if (!requestHost) return false;

        return evaluateBlockDecision(
            ruleSet.block,
            ruleSet.exception,
            requestUrl,
            requestHost,
            normalizeResourceType(resourceType),
            normalizeRequestMethod(requestMethod),
            false
        );
    }

    function shouldBlockRequest(requestUrl, resourceType, requestMethod) {
        if (!requestUrl) return false;

        requestMethod = normalizeRequestMethod(requestMethod);
        var normalizedType = normalizeResourceType(resourceType);

        networkStats.checked++;

        var cacheKey = '$' + host + '|' + requestMethod + '|' +
            normalizedType + '|' + requestUrl;
        var cached = blockResultCache[cacheKey];

        if (cached === 1) {
            networkStats.blocked++;
            return true;
        }

        if (cached === 0) return false;

        var requestHost = getHostFromUrl(requestUrl);
        if (!requestHost) return false;

        var decision = evaluateBlockDecision(
            networkBlockBucket,
            networkExceptionBucket,
            requestUrl,
            requestHost,
            normalizedType,
            requestMethod,
            true
        );

        if (blockResultCacheSize >= BLOCK_RESULT_CACHE_MAX) {
            clearBlockResultCache();
        }

        blockResultCache[cacheKey] = decision ? 1 : 0;
        blockResultCacheSize++;

        return decision;
    }

    function updateNetworkStatus() {
        var value =
            '対応 ' + networkStats.supported +
            ' / 未対応 ' + networkStats.unsupported +
            ' / 遮断 ' + networkStats.blocked;

        filterStatus.network = value;

        if (!document.getElementById(panelId)) return;

        setStatusText('mac-network-status', value);
        setStatusText(
            'mac-network-detail',
            '判定 ' + networkStats.checked +
            ' / 例外 ' + networkStats.exceptions +
            ' / fetch ' + networkStats.fetchBlocked +
            ' / XHR ' + networkStats.xhrBlocked +
            ' / 要素 ' + networkStats.elementBlocked +
            ' / Beacon ' + networkStats.beaconBlocked
        );
    }

    function scheduleNetworkStatusUpdate() {
        if (!isPanelVisible() || networkStatusTimer !== null) return;

        networkStatusTimer = setTimeout(function () {
            networkStatusTimer = null;
            updateNetworkStatus();
        }, networkStatusDelay);
    }

    function installFetchHook() {
        if (fetchHookInstalled) return true;
        if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
            return false;
        }

        try {
            var nativeFetch = window.fetch;

            var wrappedFetch = function (input, init) {
                var testSession = null;

                try {
                    if (
                        fetchTestSession &&
                        init &&
                        init.__macFetchTest === fetchTestSession
                    ) {
                        testSession = fetchTestSession;
                    }
                } catch (e) {}

                var requestUrl = '';
                var requestMethod = 'GET';
                var resourceType = 'xmlhttprequest';

                try {
                    if (typeof input === 'string') {
                        requestUrl = input;
                    } else if (input && typeof input.url === 'string' && input.url) {
                        requestUrl = input.url;

                        if (input.method) {
                            requestMethod = input.method;
                        }
                    } else if (input !== null && typeof input !== 'undefined') {
                        /* URLオブジェクト等は fetch の仕様と同じく文字列化して判定する */
                        requestUrl = String(input);
                    }

                    if (init && init.method) {
                        requestMethod = init.method;
                    }

                    resourceType = inferResourceTypeFromFetch(input, init);
                } catch (e) {}

                requestUrl = resolveRequestUrl(requestUrl);
                requestMethod = normalizeRequestMethod(requestMethod);

                /* テスト専用リクエスト：専用ルールで判定し、実通信も統計も使わない */
                if (testSession) {
                    if (shouldBlockRequestWithRuleSet(
                        requestUrl,
                        resourceType,
                        requestMethod,
                        testSession.ruleSet
                    )) {
                        return Promise.reject(
                            new TypeError('MyAdCleaner: blocked by filter')
                        );
                    }

                    return Promise.resolve({
                        __macFetchTestAllowed: true
                    });
                }

                if (
                    requestUrl &&
                    shouldBlockRequest(
                        requestUrl,
                        resourceType,
                        requestMethod
                    )
                ) {
                    networkStats.fetchBlocked++;
                    scheduleNetworkStatusUpdate();

                    return Promise.reject(
                        new TypeError('MyAdCleaner: blocked by filter')
                    );
                }

                return nativeFetch.apply(this, arguments);
            };

            window.fetch = wrappedFetch;
            fetchHookInstalled = window.fetch === wrappedFetch;
            return fetchHookInstalled;
        } catch (e) {
            fetchHookInstalled = false;
            return false;
        }
    }

    /*
     * 遮断したXHRを「通信失敗」として扱う。
     * send() を呼ばないだけでは readystatechange / error / loadend が
     * 一度も発火せず、ページ側が待ち続けるため、失敗状態を模擬する。
     */
    function fireXhrEvent(xhr, type) {
        try {
            var ev;

            if (type !== 'readystatechange' && typeof ProgressEvent === 'function') {
                ev = new ProgressEvent(type);
            } else {
                ev = new Event(type);
            }

            xhr.dispatchEvent(ev);
        } catch (e) {}
    }

    function failBlockedXhr(xhr) {
        try {
            Object.defineProperty(xhr, 'readyState', { value: 4, configurable: true });
            Object.defineProperty(xhr, 'status', { value: 0, configurable: true });
            Object.defineProperty(xhr, 'statusText', { value: '', configurable: true });
        } catch (e) {}

        /*
         * 世代番号：open() / abort() / 再度の遮断で番号が進む。
         * 予約したイベントは、世代が変わっていたら（＝同じXHRが再利用された）
         * 発火せず捨てる。これにより、新しい正当な通信へ偽の
         * error / loadend が届くのを防ぐ。
         */
        var generation = (xhr.__macXhrGen = (xhr.__macXhrGen || 0) + 1);
        var types = ['readystatechange', 'error', 'loadend'];

        setTimeout(function () {
            for (var i = 0; i < types.length; i++) {
                /* ハンドラ内で open() し直された場合も、残りのイベントは止める */
                if (xhr.__macXhrGen !== generation || !xhr.__macBlocked) return;
                fireXhrEvent(xhr, types[i]);
            }
        }, 0);
    }

    /* 同じXHRオブジェクトを open() し直したとき、模擬した状態を取り除く */
    function clearBlockedXhrState(xhr) {
        try { delete xhr.readyState; } catch (e) {}
        try { delete xhr.status; } catch (e) {}
        try { delete xhr.statusText; } catch (e) {}
    }

    function installXhrHook() {
        if (xhrHookInstalled) return true;

        if (typeof window === 'undefined' || !window.XMLHttpRequest) {
            return false;
        }

        try {
            var prototype = window.XMLHttpRequest.prototype;
            if (!prototype || !prototype.open || !prototype.send) return false;

            var nativeOpen = prototype.open;
            var nativeSend = prototype.send;

            prototype.open = function (method, url) {
                this.__macRequestUrl = resolveRequestUrl(url);
                this.__macRequestMethod = normalizeRequestMethod(method);
                this.__macResourceType = normalizeResourceType(
                    this.__macResourceType || 'xmlhttprequest'
                );
                this.__macXhrGen = (this.__macXhrGen || 0) + 1;
                if (this.__macBlocked) clearBlockedXhrState(this);
                this.__macBlocked = false;
                return nativeOpen.apply(this, arguments);
            };

            /* 遮断後に abort() された場合、予約済みイベントを取り消す */
            var nativeAbort = prototype.abort;

            if (typeof nativeAbort === 'function') {
                prototype.abort = function () {
                    if (this.__macBlocked) {
                        this.__macXhrGen = (this.__macXhrGen || 0) + 1;
                        this.__macBlocked = false;
                        clearBlockedXhrState(this);
                    }

                    return nativeAbort.apply(this, arguments);
                };
            }

            prototype.send = function () {
                var requestUrl = this.__macRequestUrl || '';
                var requestMethod = this.__macRequestMethod || 'GET';
                var resourceType = inferResourceTypeFromXhr(this);

                if (
                    requestUrl &&
                    shouldBlockRequest(
                        requestUrl,
                        resourceType,
                        requestMethod
                    )
                ) {
                    this.__macBlocked = true;
                    networkStats.xhrBlocked++;

                    failBlockedXhr(this);

                    scheduleNetworkStatusUpdate();
                    return;
                }

                return nativeSend.apply(this, arguments);
            };

            xhrHookInstalled =
                prototype.send !== nativeSend &&
                prototype.open !== nativeOpen;

            return xhrHookInstalled;
        } catch (e) {
            xhrHookInstalled = false;
            return false;
        }
    }

    /* ===== 要素（script / img / iframe 等）の読み込み遮断 =====
     * 動的に生成される要素は src 設定の時点で止める（読込開始前）。
     * HTMLに最初から書かれた要素や innerHTML 経由の要素は、
     * MutationObserver による事後除去になる（読込開始を防げない場合がある）。
     */

    var ELEMENT_SCAN_SELECTOR =
        'script[src],img[src],iframe[src],frame[src],embed[src],' +
        'object[data],video[src],audio[src],source[src],track[src],link[href],' +
        'img[srcset],source[srcset]';

    function getElementRequestType(el, attr) {
        if (!el || el.nodeType !== 1) return '';

        var tag = String(el.localName || el.tagName || '').toLowerCase();

        if (attr === 'srcset') {
            /* srcset を持つのは img と picture 内の source のみ（どちらも画像） */
            return (tag === 'img' || tag === 'source') ? 'image' : '';
        }

        if (attr === 'src') {
            if (tag === 'script') return 'script';
            if (tag === 'img') return 'image';
            if (tag === 'iframe' || tag === 'frame') return 'subdocument';
            if (tag === 'embed') return 'object';
            if (tag === 'video' || tag === 'audio' || tag === 'track') return 'media';

            if (tag === 'source') {
                var parent = el.parentNode;
                var parentTag = parent && parent.localName ?
                    String(parent.localName).toLowerCase() : '';
                return parentTag === 'picture' ? 'image' : 'media';
            }

            return '';
        }

        if (attr === 'href' && tag === 'link') {
            var rel = '';
            try { rel = String(el.getAttribute('rel') || '').toLowerCase(); } catch (e) {}
            return rel.indexOf('stylesheet') !== -1 ? 'stylesheet' : '';
        }

        if (attr === 'data' && tag === 'object') return 'object';

        return '';
    }

    function shouldBlockElementUrl(value, type) {
        if (!elementBlockEnabled) return false;
        if (!type || value === null || typeof value === 'undefined') return false;

        var raw = String(value);
        if (!raw) return false;
        if (/^\s*(data|blob|javascript|about):/i.test(raw)) return false;

        var url = resolveRequestUrl(raw);
        if (!/^https?:\/\//i.test(url)) return false;

        return shouldBlockRequest(url, type, 'GET');
    }

    /*
     * srcset の候補URLを取り出す（HTML仕様の解析手順の簡略版）。
     *  - URLは空白までの連続。末尾のカンマは候補の区切り
     *  - URL中のカンマ（例: data:image/png;base64,xxx）はそのまま保持
     *  - 記述子（1x / 100w）は括弧外のカンマまで読み飛ばす
     */
    function parseSrcsetUrls(value) {
        var s = String(value);
        var n = s.length;
        var urls = [];
        var i = 0;
        var start, url, depth, c;

        while (i < n && urls.length < 50) {
            while (i < n && /[\s,]/.test(s.charAt(i))) i++;
            if (i >= n) break;

            start = i;
            while (i < n && !/\s/.test(s.charAt(i))) i++;
            url = s.substring(start, i);

            if (/,$/.test(url)) {
                url = url.replace(/,+$/, '');
            } else {
                depth = 0;

                while (i < n) {
                    c = s.charAt(i);

                    if (c === '(') {
                        depth++;
                    } else if (c === ')' && depth > 0) {
                        depth--;
                    } else if (c === ',' && depth === 0) {
                        i++;
                        break;
                    }

                    i++;
                }
            }

            if (url) urls.push(url);
        }

        return urls;
    }

    /* 候補のうち1つでも遮断対象なら、ブラウザが選び得るので全体を遮断する */
    function shouldBlockSrcsetValue(value, type) {
        if (!elementBlockEnabled || !type) return false;
        if (value === null || typeof value === 'undefined') return false;

        var raw = String(value);
        if (!raw || raw.length > 8192) return false;

        var urls = parseSrcsetUrls(raw);

        for (var i = 0; i < urls.length; i++) {
            if (shouldBlockElementUrl(urls[i], type)) return true;
        }

        return false;
    }

    /* srcset だけを止める。代わりの src があれば画像は表示し続ける */
    function neutralizeBlockedSrcset(el) {
        networkStats.elementBlocked++;
        scheduleNetworkStatusUpdate();

        try {
            (nativeElementSetAttribute || el.setAttribute)
                .call(el, 'data-mac-blocked-srcset', '1');
        } catch (e) {}

        var tag = String(el.localName || '').toLowerCase();
        var hasSrc = false;

        try { hasSrc = !!el.getAttribute('src'); } catch (e) {}

        if (tag === 'img' && !hasSrc) {
            try { el.style.setProperty('display', 'none', 'important'); } catch (e) {}

            setTimeout(function () {
                try { el.dispatchEvent(new Event('error')); } catch (e) {}
            }, 0);
        }
    }

    function markElementBlocked(el) {
        try {
            (nativeElementSetAttribute || el.setAttribute)
                .call(el, 'data-mac-blocked', '1');
        } catch (e) {}
    }

    /* 設定時点の遮断：srcを設定せず、読込失敗として通知する */
    function neutralizeBlockedElement(el, type) {
        networkStats.elementBlocked++;
        scheduleNetworkStatusUpdate();

        markElementBlocked(el);

        try {
            if (type === 'image' || type === 'subdocument' ||
                type === 'object' || type === 'media') {
                el.style.setProperty('display', 'none', 'important');
            }
        } catch (e) {}

        if (type === 'script' || type === 'image' ||
            type === 'stylesheet' || type === 'media') {
            setTimeout(function () {
                try { el.dispatchEvent(new Event('error')); } catch (e) {}
            }, 0);
        }
    }

    /* 追加済み要素の事後除去 */
    function removeBlockedElement(el, type) {
        networkStats.elementBlocked++;
        scheduleNetworkStatusUpdate();

        markElementBlocked(el);

        try {
            if (type === 'script' || type === 'subdocument' ||
                type === 'object' || type === 'stylesheet') {
                if (el.parentNode) el.parentNode.removeChild(el);
            } else {
                el.style.setProperty('display', 'none', 'important');
                el.removeAttribute('src');
            }
        } catch (e) {}
    }

    /* 追加済み要素の検査。ルールが変わらない限り、同じ要素は一度しか検査しない */
    function checkExistingElement(el) {
        try {
            if (checkedElements) {
                if (checkedElements.get(el) === elementCheckEpoch) return;
                checkedElements.set(el, elementCheckEpoch);
            }

            var tag = String(el.localName || '').toLowerCase();
            var attrs;

            if (tag === 'object') attrs = ['data'];
            else if (tag === 'link') attrs = ['href'];
            else if (tag === 'img' || tag === 'source') attrs = ['src', 'srcset'];
            else attrs = ['src'];

            for (var i = 0; i < attrs.length; i++) {
                var attr = attrs[i];
                var value = el.getAttribute(attr);

                if (value === null) continue;

                var type = getElementRequestType(el, attr);
                if (!type) continue;

                if (attr === 'srcset') {
                    if (shouldBlockSrcsetValue(value, type)) {
                        neutralizeBlockedSrcset(el);
                        el.removeAttribute('srcset');
                    }
                } else if (el.getAttribute('data-mac-blocked') !== '1' &&
                    shouldBlockElementUrl(value, type)) {
                    removeBlockedElement(el, type);
                    return;
                }
            }
        } catch (e) {}
    }

    function elementBlockActive() {
        return elementBlockEnabled && elementHooksInstalled;
    }

    function collectElementsForBlocking(root, out) {
        if (!root || root.nodeType !== 1) return;

        try {
            if (root.matches && root.matches(ELEMENT_SCAN_SELECTOR)) {
                out.push(root);
            }

            if (root.querySelectorAll) {
                var found = root.querySelectorAll(ELEMENT_SCAN_SELECTOR);

                for (var i = 0; i < found.length; i++) out.push(found[i]);
            }
        } catch (e) {}
    }

    /* 同期版（互換・テスト用）。通常の監視経路は下の遅延キューを使う */
    function scanElementForBlocking(root) {
        if (!elementBlockActive()) return;

        var list = [];
        collectElementsForBlocking(root, list);

        for (var i = 0; i < list.length; i++) checkExistingElement(list[i]);
    }

    function nowMs() {
        return new Date().getTime();
    }

    /* 親が既に待ち行列にあるノードは、親のサブツリー走査で含まれるので除く */
    function dedupeObserverRoots(roots) {
        if (roots.length < 2 || typeof Set !== 'function') return roots;

        var set = new Set(roots);
        var out = [];

        for (var i = 0; i < roots.length; i++) {
            var p = roots[i].parentNode;
            var covered = false;

            while (p) {
                if (set.has(p)) {
                    covered = true;
                    break;
                }
                p = p.parentNode;
            }

            if (!covered) out.push(roots[i]);
        }

        return out;
    }

    function queueObserverNode(node) {
        if (observerRoots.length >= OBSERVER_ROOT_LIMIT) {
            /* 溜まりすぎたら個別追跡をやめ、文書全体を1回走査する */
            observerOverflow = true;
            return;
        }

        observerRoots.push(node);
    }

    function scheduleObserverWork(delay) {
        if (observerWorkScheduled) return;

        observerWorkScheduled = true;

        if (!delay && typeof window.requestIdleCallback === 'function') {
            try {
                window.requestIdleCallback(runObserverWork, { timeout: 500 });
                return;
            } catch (e) {}
        }

        setTimeout(runObserverWork, delay || 16);
    }

    function runObserverWork() {
        observerWorkScheduled = false;

        var started = nowMs();
        var i;

        /* 1. 追加ノードの展開（サブツリー内の対象要素を集める） */
        if (observerOverflow) {
            observerOverflow = false;
            observerRoots = [];

            if (document.documentElement) {
                observerRoots.push(document.documentElement);
            }
        }

        var roots = dedupeObserverRoots(observerRoots);
        observerRoots = [];

        for (i = 0; i < roots.length; i++) {
            /* 少なくとも1件は進める。以降は時間予算を超えたら次回へ */
            if (i > 0 && nowMs() - started > OBSERVER_SLICE_MS) break;

            var root = roots[i];

            if (root.isConnected === false) continue;

            if (isTargetDomain) cleanAdSpaceInNode(root);
            if (elementBlockActive()) collectElementsForBlocking(root, observerChecks);
        }

        if (i < roots.length) {
            observerRoots = roots.slice(i).concat(observerRoots);
        }

        /* 2. 要素の検査（時間予算つき） */
        while (observerCheckIndex < observerChecks.length) {
            if (nowMs() - started > OBSERVER_SLICE_MS) break;

            checkExistingElement(observerChecks[observerCheckIndex++]);
        }

        if (observerCheckIndex >= observerChecks.length) {
            observerChecks = [];
            observerCheckIndex = 0;
        }

        if (observerRoots.length || observerCheckIndex < observerChecks.length) {
            scheduleObserverWork(4);
        }
    }

    function scheduleDocumentElementScan() {
        if (elementScanScheduled || !elementHooksInstalled) return;

        elementScanScheduled = true;

        setTimeout(function () {
            elementScanScheduled = false;

            try {
                if (document.documentElement) {
                    /* ルールが変わった可能性があるので、全要素を再検査の対象にする */
                    elementCheckEpoch++;
                    observerRoots.push(document.documentElement);
                    scheduleObserverWork();
                }
            } catch (e) {}
        }, 0);
    }

    function hookElementUrlProperty(ctorName, prop, attr, isSrcset) {
        try {
            var Ctor = window[ctorName];
            if (!Ctor || !Ctor.prototype) return false;

            var proto = Ctor.prototype;
            var desc = Object.getOwnPropertyDescriptor(proto, prop);

            if (!desc || typeof desc.set !== 'function' || !desc.configurable) {
                return false;
            }

            var nativeSet = desc.set;

            Object.defineProperty(proto, prop, {
                configurable: true,
                enumerable: desc.enumerable,
                get: desc.get,
                set: function (value) {
                    try {
                        var type = getElementRequestType(this, attr);

                        if (type) {
                            if (isSrcset) {
                                if (shouldBlockSrcsetValue(value, type)) {
                                    neutralizeBlockedSrcset(this);
                                    return;
                                }
                            } else if (shouldBlockElementUrl(value, type)) {
                                neutralizeBlockedElement(this, type);
                                return;
                            }
                        }
                    } catch (e) {}

                    return nativeSet.call(this, value);
                }
            });

            return true;
        } catch (e) {
            return false;
        }
    }

    function hookSendBeacon() {
        try {
            if (typeof navigator === 'undefined' ||
                typeof navigator.sendBeacon !== 'function') {
                return false;
            }

            var nativeBeacon = navigator.sendBeacon;

            var wrappedBeacon = function (url) {
                try {
                    var resolved = resolveRequestUrl(url);

                    if (
                        elementBlockEnabled &&
                        /^https?:\/\//i.test(resolved) &&
                        shouldBlockRequest(resolved, 'ping', 'POST')
                    ) {
                        networkStats.beaconBlocked++;
                        scheduleNetworkStatusUpdate();
                        return false;
                    }
                } catch (e) {}

                return nativeBeacon.apply(this, arguments);
            };

            var proto = window.Navigator && window.Navigator.prototype;

            if (proto && proto.sendBeacon === nativeBeacon) {
                proto.sendBeacon = wrappedBeacon;
            } else {
                navigator.sendBeacon = wrappedBeacon;
            }

            return true;
        } catch (e) {
            return false;
        }
    }

    function installElementHooks() {
        if (elementHooksInstalled) return true;
        if (!elementBlockEnabled) return false;

        var ok = false;

        try {
            var nativeSetAttribute =
                window.Element && window.Element.prototype &&
                window.Element.prototype.setAttribute;

            if (typeof nativeSetAttribute === 'function') {
                nativeElementSetAttribute = nativeSetAttribute;

                var wrappedSetAttribute = function (name, value) {
                    try {
                        if (typeof name === 'string') {
                            var attr = name.toLowerCase();

                            if (
                                attr === 'src' || attr === 'href' ||
                                attr === 'data' || attr === 'srcset'
                            ) {
                                var type = getElementRequestType(this, attr);

                                if (type) {
                                    if (attr === 'srcset') {
                                        if (shouldBlockSrcsetValue(value, type)) {
                                            neutralizeBlockedSrcset(this);
                                            return;
                                        }
                                    } else if (shouldBlockElementUrl(value, type)) {
                                        neutralizeBlockedElement(this, type);
                                        return;
                                    }
                                }
                            }
                        }
                    } catch (e) {}

                    return nativeSetAttribute.apply(this, arguments);
                };

                window.Element.prototype.setAttribute = wrappedSetAttribute;
                ok = window.Element.prototype.setAttribute === wrappedSetAttribute;
            }
        } catch (e) {}

        var targets = [
            ['HTMLScriptElement', 'src', 'src'],
            ['HTMLImageElement', 'src', 'src'],
            ['HTMLIFrameElement', 'src', 'src'],
            ['HTMLEmbedElement', 'src', 'src'],
            ['HTMLMediaElement', 'src', 'src'],
            ['HTMLSourceElement', 'src', 'src'],
            ['HTMLTrackElement', 'src', 'src'],
            ['HTMLObjectElement', 'data', 'data'],
            ['HTMLLinkElement', 'href', 'href'],
            ['HTMLImageElement', 'srcset', 'srcset', true],
            ['HTMLSourceElement', 'srcset', 'srcset', true]
        ];

        for (var i = 0; i < targets.length; i++) {
            if (hookElementUrlProperty(targets[i][0], targets[i][1], targets[i][2], targets[i][3])) {
                ok = true;
            }
        }

        hookSendBeacon();

        elementHooksInstalled = ok;
        return ok;
    }

    function updateElementBlockUi() {
        setStatusText(
            'mac-element-block-status',
            elementBlockEnabled ? 'ON' : 'OFF'
        );

        var button = document.getElementById('mac-element-block-toggle');

        if (button) {
            button.textContent = elementBlockEnabled ? 'OFFにする' : 'ONにする';
        }
    }

    function setElementBlockEnabled(enabled) {
        elementBlockEnabled = !!enabled;

        try {
            if (window.localStorage) {
                if (elementBlockEnabled) {
                    window.localStorage.removeItem(ELEMENT_BLOCK_STORAGE_KEY);
                } else {
                    window.localStorage.setItem(ELEMENT_BLOCK_STORAGE_KEY, 'off');
                }
            }
        } catch (e) {}

        /* ON にしたとき、フックが未導入なら導入する（導入済みならスイッチだけで有効になる） */
        if (elementBlockEnabled) installNetworkHooks();

        updateElementBlockUi();
    }

    function installNetworkHooks() {
        fetchHookInstalled = installFetchHook();
        xhrHookInstalled = installXhrHook();
        elementHooksInstalled = installElementHooks();

        networkHooksInstalled =
            fetchHookInstalled || xhrHookInstalled || elementHooksInstalled;

        scheduleDocumentElementScan();

        return networkHooksInstalled;
    }

    function rebuildNetworkRules() {
        var nextBlockRules = [];
        var nextExceptionRules = [];
        var i;

        for (i = 0; i < easyListNetworkRules.length; i++) {
            nextBlockRules.push(easyListNetworkRules[i]);
        }

        for (i = 0; i < privacyNetworkRules.length; i++) {
            nextBlockRules.push(privacyNetworkRules[i]);
        }

        for (i = 0; i < easyListNetworkExceptions.length; i++) {
            nextExceptionRules.push(easyListNetworkExceptions[i]);
        }

        for (i = 0; i < privacyNetworkExceptions.length; i++) {
            nextExceptionRules.push(privacyNetworkExceptions[i]);
        }

        networkBlockRules = nextBlockRules;
        networkExceptionRules = nextExceptionRules;

        rebuildNetworkRuleIndex();
        updateNetworkStatus();
    }

    function updateNetworkStatsFromParsed() {
        networkStats.easyListParsed = easyListNetworkRules.length;
        networkStats.privacyParsed = privacyNetworkRules.length;

        networkStats.supported =
            easyListNetworkRules.length + privacyNetworkRules.length;

        networkStats.unsupported =
            (networkStats._easyListUnsupported || 0) +
            (networkStats._privacyUnsupported || 0);

        rebuildNetworkRules();
    }

    function getElementClassName(element) {
        if (!element) return '';

        var value = '';

        try {
            if (typeof element.className === 'string') {
                value = element.className;
            } else if (
                element.className &&
                typeof element.className.baseVal === 'string'
            ) {
                value = element.className.baseVal;
            }
        } catch (e) {}

        return String(value).replace(/\s+/g, ' ').trim();
    }

    function getElementIdentity(element) {
        if (!element || element.nodeType !== 1) return '';

        var value = ' ' + (element.id || '');
        value += ' ' + getElementClassName(element);

        var parent = element.parentElement;
        var depth = 0;

        while (parent && depth < 2) {
            value += ' ' + (parent.id || '');
            value += ' ' + getElementClassName(parent);
            parent = parent.parentElement;
            depth++;
        }

        return value.toLowerCase();
    }

    function isLikelyAdElement(element) {
        var identity = getElementIdentity(element);

        if (/adsbygoogle|google_ads|div-gpt-ad|doubleclick|googlesyndication|adservice|advertisement|sponsored|sponsor|outbrain|taboola|criteo|adnxs|ad[-_]?slot|ad[-_]?container|ad[-_]?banner|ad[-_]?space|ad[-_]?box|ad[-_]?footer|footer[-_]?ad|bottom[-_]?ad|sticky[-_]?ad|floating[-_]?ad|pr[-_]?banner/i.test(identity)) {
            return true;
        }

        if (String(element.tagName || '').toLowerCase() === 'ins') {
            return true;
        }

        if (String(element.tagName || '').toLowerCase() === 'iframe') {
            var src = '';
            try {
                src = element.getAttribute('src') || '';
            } catch (e) {}

            if (/doubleclick|googlesyndication|adservice/i.test(src)) {
                return true;
            }
        }

        return false;
    }

    function classifyAdType(element) {
        var identity = getElementIdentity(element);

        if (/sticky|fixed|floating|overlay|bottom[-_]?ad|ad[-_]?bottom/i.test(identity)) {
            return '固定広告候補';
        }

        if (/article|infeed|in[-_]?feed|inline|content|post/i.test(identity)) {
            return '記事内広告候補';
        }

        if (/banner|rectangle|leaderboard|skyscraper/i.test(identity)) {
            return 'バナー広告候補';
        }

        if (/adsbygoogle|google_ads|div-gpt-ad|doubleclick|googlesyndication/i.test(identity)) {
            return '広告配信枠候補';
        }

        return '種類不明';
    }

    function getParentChainInfo(element, maxDepth) {
        var parents = [];
        var current = element ? element.parentElement : null;
        var depth = 0;

        while (current && current.nodeType === 1 && depth < maxDepth) {
            var tag = '';
            var id = '';
            try {
                tag = String(current.tagName || 'UNKNOWN').toUpperCase();
                id = current.id || '';
            } catch (e) {}

            var cls = getElementClassName(current);
            var label = tag +
                (id ? '#' + shortenDiagnosticText(id, 45) : '') +
                (cls ? '.' + shortenDiagnosticText(cls, 70) : '');

            parents.push(label);
            current = current.parentElement;
            depth++;
        }

        return parents;
    }

    function countHiddenTargets() {
        var result = {
            matchedSelectors: 0,
            matchedElements: 0,
            diagnosticItems: []
        };

        if (!document.querySelectorAll) return result;

        var selectors = activeSelectors.slice(0);
        var privacySelectors = activePrivacySelectors;
        var siteSelectors = activeSiteSelectors;
        var elements = [];
        var elementSelectors = [];
        var elementIndexMap = typeof Map === 'function' ? new Map() : null;

        var i, j, matches, element, index;

        for (i = 0; i < privacySelectors.length; i++) {
            addUnique(selectors, privacySelectors[i]);
        }

        for (i = 0; i < siteSelectors.length; i++) {
            addUnique(selectors, siteSelectors[i]);
        }

        for (i = 0; i < selectors.length; i++) {
            var selector = selectors[i];
            if (!isSafeSelector(selector)) continue;

            try {
                matches = document.querySelectorAll(selector);

                if (matches.length > 0) result.matchedSelectors++;

                for (j = 0; j < matches.length; j++) {
                    element = matches[j];

                    if (elementIndexMap) {
                        index = elementIndexMap.has(element) ?
                            elementIndexMap.get(element) : -1;
                    } else {
                        index = elements.indexOf(element);
                    }

                    if (index === -1) {
                        index = elements.length;
                        elements.push(element);
                        elementSelectors.push([selector]);
                        if (elementIndexMap) {
                            elementIndexMap.set(element, index);
                        }
                    } else {
                        addUnique(elementSelectors[index], selector);
                    }
                }
            } catch (e) {}
        }

        result.matchedElements = elements.length;

        for (i = 0; i < elements.length && i < maxDiagnosticElements; i++) {
            element = elements[i];

            var tag = '';
            var id = '';

            try {
                tag = String(element.tagName || 'UNKNOWN').toUpperCase();
                id = element.id || '';
            } catch (e) {}

            var className = getElementClassName(element);
            var likelyAd = isLikelyAdElement(element);
            var selectorList = elementSelectors[i] || [];
            var parents = getParentChainInfo(element, 2);

            result.diagnosticItems.push({
                number: i + 1,
                tag: tag,
                id: shortenDiagnosticText(id, 80),
                className: shortenDiagnosticText(className, 120),
                parents: parents,
                likelyAd: likelyAd,
                adType: likelyAd ? classifyAdType(element) : '要確認',
                selectors: selectorList.slice(0, maxDiagnosticSelectors),
                extraSelectorCount: Math.max(
                    0, selectorList.length - maxDiagnosticSelectors
                )
            });
        }

        return result;
    }

    function setDiagnosticText(text) {
        lastDiagnosticText = String(text || '');

        var output = document.getElementById('mac-diagnostic-details');
        if (output) output.value = lastDiagnosticText;
    }

    function renderDiagnosticDetails(items, totalCount) {
        if (!items || !items.length) {
            setDiagnosticText('一致した要素はありません。');
            return;
        }

        var lines = [
            '診断対象：' + totalCount + '件',
            '表示：最大' + maxDiagnosticElements + '件',
            ''
        ];

        for (var i = 0; i < items.length; i++) {
            var item = items[i];

            lines.push(
                '【' + item.number + '】' +
                (item.likelyAd ? '広告候補' : '要確認') +
                ' / ' + item.adType
            );

            lines.push('タグ：' + item.tag);
            if (item.id) lines.push('ID：' + item.id);
            if (item.className) lines.push('CLASS：' + item.className);
            if (item.parents && item.parents.length) {
                lines.push('親要素：' + item.parents.join(' < '));
            }

            if (item.selectors.length) {
                lines.push('一致セレクタ：');

                for (var j = 0; j < item.selectors.length; j++) {
                    lines.push('  ' + item.selectors[j]);
                }

                if (item.extraSelectorCount > 0) {
                    lines.push('  他 ' + item.extraSelectorCount + '件');
                }
            }

            lines.push('');
        }

        if (totalCount > items.length) {
            lines.push(
                '※残り' + (totalCount - items.length) +
                '件は表示していません。'
            );
        }

        lines.push('');
        lines.push('※広告候補は名前・属性からの簡易推定です。');
        setDiagnosticText(lines.join('\n'));
    }

    function setCopyStatus(message, color) {
        var status = document.getElementById('mac-copy-status');
        if (!status) return;

        status.textContent = message;
        status.style.color = color || '#333333';
    }

    function tryExecCommandCopy(text, textareaId) {
        var output = document.getElementById(textareaId);
        if (!output || !document.execCommand) return false;

        try {
            output.value = text;
            output.focus();
            output.select();

            if (output.setSelectionRange) {
                output.setSelectionRange(0, output.value.length);
            }

            return document.execCommand('copy') === true;
        } catch (e) {
            return false;
        }
    }

    function prepareManualCopy(text, textareaId, statusId) {
        var output = document.getElementById(textareaId);

        if (!output) {
            setStatusText(statusId, 'コピーできません。診断欄がありません。');
            return;
        }

        output.value = text;

        try {
            output.focus();
            output.select();

            if (output.setSelectionRange) {
                output.setSelectionRange(0, output.value.length);
            }
        } catch (e) {}

        setStatusText(
            statusId,
            '自動コピー不可。選択状態の欄から手動でコピーしてください。'
        );
    }

    function copyText(text, textareaId, statusId) {
        setStatusText(statusId, 'コピーを試行しています...');

        try {
            if (
                navigator.clipboard &&
                typeof navigator.clipboard.writeText === 'function'
            ) {
                var promise = navigator.clipboard.writeText(text);

                if (promise && typeof promise.then === 'function') {
                    promise.then(function () {
                        setStatusText(statusId, 'コピー成功！');
                    }).catch(function () {
                        fallbackCopyText(text, textareaId, statusId);
                    });
                    return;
                }
            }
        } catch (e) {}

        fallbackCopyText(text, textareaId, statusId);
    }

    function fallbackCopyText(text, textareaId, statusId) {
        if (tryExecCommandCopy(text, textareaId)) {
            setStatusText(statusId, 'コピー成功！（代替方式）');
        } else {
            prepareManualCopy(text, textareaId, statusId);
        }
    }

    function copyDiagnosticText() {
        copyText(
            lastDiagnosticText || '診断結果はありません。',
            'mac-diagnostic-details',
            'mac-copy-status'
        );
    }

    function setSelfDiagnosticStatus(message, color) {
        var status = document.getElementById('mac-self-diagnostic-status');
        if (!status) return;

        status.textContent = message;
        status.style.color = color || '#dddddd';
    }

    function setSelfDiagnosticCopyStatus(message, color) {
        var status = document.getElementById('mac-self-diagnostic-copy-status');
        if (!status) return;

        status.textContent = message;
        status.style.color = color || '#dddddd';
    }

    function appendUnsupportedRuleDiagnostics(lines) {
        var d = networkRuleDiagnostics;
        var names = [];

        for (var name in d.categories) {
            if (Object.prototype.hasOwnProperty.call(d.categories, name)) {
                names.push(name);
            }
        }

        lines.push('');
        lines.push('------------------------------');
        lines.push('未対応ルール分類');
        lines.push('分類記録数：' + d.total);

        if (!names.length) {
            lines.push('未対応ルールの分類記録はありません。');
            lines.push('------------------------------');
            return;
        }

        for (var i = 0; i < names.length; i++) {
            name = names[i];

            lines.push('');
            lines.push('【' + name + '】' + d.categories[name] + '件');

            var examples = d.samples[name] || [];

            for (var j = 0; j < examples.length; j++) {
                lines.push('  例：' + examples[j]);
            }
        }

        lines.push('');
        lines.push('※分類記録数は未対応ルール数と一致しない場合があります。');
        lines.push('※複数の未対応オプションを持つルールは複数回記録されます。');
        lines.push('------------------------------');
    }

    function runSelfDiagnostic() {
        var lines = [];
        var passed = 0;
        var failed = 0;
        var info = 0;

        function addResult(name, state, detail) {
            var status;

            if (state === true) {
                status = '正常';
                passed++;
            } else if (state === false) {
                status = '異常';
                failed++;
            } else {
                status = '情報';
                info++;
            }

            lines.push('[' + status + '] ' + name);
            if (detail) lines.push('  ' + detail);
        }

        lines.push('MyAdCleaner v' + VERSION);
        lines.push('自己診断結果');
        lines.push('実行日時：' + new Date().toLocaleString());
        lines.push('対象サイト：' + getCurrentHost());
        lines.push('');

        addResult('拡張機能の初期化', initialized,
            initialized ? '初期化済み' : '初期化されていません');

        var shield = document.getElementById(shieldId);
        addResult('盾ボタン', !!shield,
            shield ? 'DOM上に存在します' : '見つかりません');

        var panel = document.getElementById(panelId);
        addResult('ステータスパネル', !!panel,
            panel ? 'DOM上に存在します' : '見つかりません');

        var httpGetAvailable = typeof SLEX_httpGet === 'function';
        addResult('SLEX_httpGet', httpGetAvailable,
            httpGetAvailable ? '利用可能です' : '利用できません');

        addResult('EasyList取得',
            filterStatus.easyList.indexOf('取得成功') === 0,
            filterStatus.easyList);

        addResult('EasyList解析', easyListParsed,
            easyListParsed ? '解析処理が完了しています' : '未完了');

        addResult('EasyList CSS適用',
            easyListCssInstalled && isManagedStyleEffective(easyListStyleId) &&
                easyListAppliedCount > 0,
            easyListAppliedCount + '件（' + describeManagedStyle(easyListStyleId) + '）');

        addResult('EasyPrivacy取得', easyPrivacyFetched, filterStatus.privacy);
        addResult('EasyPrivacy解析', easyPrivacyParsed,
            easyPrivacyParsed ? 'CSS・通信ルールの解析が完了しています' : '解析未完了');

        addResult('EasyPrivacy CSS適用',
            easyPrivacyCssInstalled && isManagedStyleEffective(privacyStyleId) &&
                privacyAppliedCount > 0,
            privacyAppliedCount + '件（' + describeManagedStyle(privacyStyleId) + '）');

        addResult('CSS再取り付け', null,
            '外されたCSSを取り付け直した回数: ' + styleReattachCount);

        addResult('通信ルール解析', networkStats.supported > 0,
            '対応 ' + networkStats.supported +
            ' / 未対応 ' + networkStats.unsupported);

        addResult('通信ルール索引',
            !!networkBlockBucket && !!networkExceptionBucket,
            'ドメイン別索引を構築済み');

        addResult('fetchフック', fetchHookInstalled,
            fetchHookInstalled ? 'fetch通信を判定可能です' : '利用できないか、設定できません');

        addResult('XMLHttpRequestフック', xhrHookInstalled,
            xhrHookInstalled ? 'XHR通信を判定可能です' : '利用できないか、設定できません');

        addResult('要素フック（src / setAttribute）',
            elementBlockEnabled ? elementHooksInstalled : null,
            !elementBlockEnabled ?
                'このサイトでは要素遮断をOFFにしています' :
                (elementHooksInstalled ?
                    'script・img・iframe等のsrc設定を判定可能です' :
                    '利用できないか、設定できません'));

        addResult('通信遮断', null,
            'fetch・XHR・動的に追加される要素・sendBeaconが対象です。HTMLに最初から書かれた要素は読込開始後の除去になります');

        addResult('MutationObserver', observerStarted && !!observer,
            observerStarted && observer ? 'DOM監視を開始しています' : '監視が開始されていません');

        addResult('広告診断欄',
            !!document.getElementById('mac-diagnostic-details'),
            '広告診断表示欄');

        addResult('広告診断コピー機能',
            !!document.getElementById('mac-diagnostic-copy'),
            'コピー操作ボタン');

        addResult('自己診断表示欄',
            !!document.getElementById('mac-self-diagnostic-details'),
            '自己診断表示欄');

        addResult('条件テスト欄',
            !!document.getElementById('mac-condition-test-details'),
            'POST・除外ドメイン条件テスト表示欄');

        addResult('fetchテスト欄',
            !!document.getElementById('mac-fetch-test-details'),
            'fetch通信遮断テスト表示欄');

        lines.push('');
        lines.push('------------------------------');
        lines.push('ネットワークルール統計');
        lines.push('EasyList：' + networkStats.easyListParsed);
        lines.push('EasyPrivacy：' + networkStats.privacyParsed);
        lines.push('対応ルール：' + networkStats.supported);
        lines.push('未対応ルール：' + networkStats.unsupported);
        lines.push('判定回数：' + networkStats.checked);
        lines.push('遮断回数：' + networkStats.blocked);
        lines.push('例外回数：' + networkStats.exceptions);
        lines.push('fetch遮断：' + networkStats.fetchBlocked);
        lines.push('XHR遮断：' + networkStats.xhrBlocked);
        lines.push('------------------------------');

        appendUnsupportedRuleDiagnostics(lines);

        lines.push('正常：' + passed + '項目');
        lines.push('異常：' + failed + '項目');
        lines.push('情報：' + info + '項目');
        lines.push('------------------------------');

        lines.push(
            failed === 0 ?
            '総合結果：確認可能な項目に異常はありません。' :
            '総合結果：異常項目があります。詳細を確認してください。'
        );

        lastSelfDiagnosticText = lines.join('\n');

        var output = document.getElementById('mac-self-diagnostic-details');
        if (output) output.value = lastSelfDiagnosticText;

        setSelfDiagnosticStatus(
            '正常 ' + passed + ' / 異常 ' + failed + ' / 情報 ' + info,
            failed > 0 ? '#ff7777' : '#8be28b'
        );
    }

    function copySelfDiagnosticText() {
        copyText(
            lastSelfDiagnosticText,
            'mac-self-diagnostic-details',
            'mac-self-diagnostic-copy-status'
        );
    }

    function updateElementCount() {
        countTimer = null;

        var result = countHiddenTargets();
        var value =
            '一致セレクタ ' + result.matchedSelectors +
            ' / 一致要素 ' + result.matchedElements + '件';

        lastElementCount = result.matchedElements;
        diagnosticInitialScanDone = true;

        setPanelStatus('elementCount', 'mac-element-count', value);
        renderDiagnosticDetails(result.diagnosticItems, result.matchedElements);
        setCopyStatus('診断結果を更新しました。', '#555555');
    }

    function scheduleElementCount() {
        if (countTimer !== null) return;

        countTimer = setTimeout(function () {
            updateElementCount();
        }, countDelay);
    }

    function isOwnStyleNode(node) {
        if (!node || node.nodeType !== 1) return false;

        return node.id === easyListStyleId ||
            node.id === privacyStyleId ||
            node.id === siteStyleId;
    }

    function scheduleUpdate() {
        if (updateTimer !== null) return;

        updateTimer = setTimeout(function () {
            updateTimer = null;
            ensureManagedStylesAttached();
            showShield();
        }, updateDelay);
    }

    function startObserver() {
        if (observerStarted || !document.documentElement) return;
        if (typeof MutationObserver === 'undefined') return;

        observerStarted = true;

        observer = new MutationObserver(function (mutations) {
            var changed = false;
            var styleRemoved = false;
            var needWork = isTargetDomain || elementBlockActive();
            var i, j, mutation, node;

            /*
             * コールバックでは「追加ノードを記録するだけ」にする。
             * 重い走査・判定は遅延キュー（runObserverWork）で時間予算内に行う。
             */
            for (i = 0; i < mutations.length; i++) {
                mutation = mutations[i];
                if (mutation.type !== 'childList') continue;

                /* 自分のCSS要素が外されたら、すぐ取り付け直す */
                for (j = 0; mutation.removedNodes && j < mutation.removedNodes.length; j++) {
                    node = mutation.removedNodes[j];

                    if (node && node.nodeType === 1 && isOwnStyleNode(node)) {
                        styleRemoved = true;
                    }
                }

                for (j = 0; j < mutation.addedNodes.length; j++) {
                    node = mutation.addedNodes[j];

                    if (!node || node.nodeType !== 1) continue;
                    if (isOwnStyleNode(node)) continue;

                    changed = true;
                    if (needWork) queueObserverNode(node);
                }
            }

            if (needWork && (observerRoots.length || observerOverflow)) {
                scheduleObserverWork();
            }

            if (styleRemoved) ensureManagedStylesAttached();
            if (changed) scheduleUpdate();
        });

        /* adoptedStyleSheets の上書きは検知できないため、低頻度で確認する */
        if (!styleWatchTimer) {
            styleWatchTimer = setInterval(function () {
                if (!document.hidden) ensureManagedStylesAttached();
            }, STYLE_WATCH_INTERVAL);
        }

        observer.observe(document.documentElement, {
            childList: true,
            subtree: true
        });
    }

    function initializeSiteFilters() {
        applySiteFilters();
    }

    function updateFilterPanel() {
        setStatusText('mac-domain-status', filterStatus.domain);
        setStatusText('mac-easylist-status', filterStatus.easyList);
        setStatusText('mac-privacy-status', filterStatus.privacy);
        setStatusText('mac-rule-stats', filterStatus.ruleStats);
        setStatusText('mac-applied-css', filterStatus.appliedCss);
        setStatusText('mac-privacy-css', filterStatus.privacyCss);
        setStatusText('mac-site-css', filterStatus.siteCss);
        setStatusText('mac-element-count', filterStatus.elementCount);
        setStatusText('mac-network-status', filterStatus.network);
    }

    /* ===== フィルターリストのキャッシュ（IndexedDB） =====
     * localStorage は容量が小さく、サイト自身のストレージを圧迫する恐れが
     * あるため IndexedDB を使用する。使えない環境では従来どおり毎回取得する。
     */

    var FILTER_CACHE_DB = 'mac-filter-cache';
    var FILTER_CACHE_STORE = 'lists';
    var FILTER_CACHE_TTL = 24 * 60 * 60 * 1000;
    var FILTER_CACHE_TIMEOUT = 1500;

    /* 開いている接続の一覧（ページを離れるときにまとめて閉じる） */
    var trackedFilterCacheDbs = [];

    function closeFilterCacheDb(db) {
        if (!db) return;

        /* 保留中のトランザクションがあれば、完了後に閉じられる */
        try { db.close(); } catch (e) {}

        var i = trackedFilterCacheDbs.indexOf(db);
        if (i !== -1) trackedFilterCacheDbs.splice(i, 1);
    }

    try {
        if (typeof window.addEventListener === 'function') {
            window.addEventListener('pagehide', function () {
                var list = trackedFilterCacheDbs.slice();

                for (var i = 0; i < list.length; i++) {
                    closeFilterCacheDb(list[i]);
                }
            });
        }
    } catch (e) {}

    function openFilterCacheDb(callback) {
        var done = false;

        function finish(db) {
            if (done) return;
            done = true;
            callback(db);
        }

        try {
            if (typeof indexedDB === 'undefined' || !indexedDB) {
                finish(null);
                return;
            }

            var request = indexedDB.open(FILTER_CACHE_DB, 1);

            request.onupgradeneeded = function () {
                try {
                    var db = request.result;
                    if (!db.objectStoreNames.contains(FILTER_CACHE_STORE)) {
                        db.createObjectStore(FILTER_CACHE_STORE, {
                            keyPath: 'url'
                        });
                    }
                } catch (e) {}
            };

            request.onsuccess = function () {
                var db = request.result;

                /* タイムアウト等で既に見切った後に成功した接続は、使われないので閉じる */
                if (done) {
                    try { db.close(); } catch (e) {}
                    return;
                }

                /* 他のタブがバージョンを上げようとしたら、自分から接続を閉じる */
                try {
                    db.onversionchange = function () {
                        closeFilterCacheDb(db);
                    };
                } catch (e) {}

                trackedFilterCacheDbs.push(db);
                finish(db);
            };
            request.onerror = function () { finish(null); };
            request.onblocked = function () { finish(null); };

            setTimeout(function () { finish(null); }, FILTER_CACHE_TIMEOUT);
        } catch (e) {
            finish(null);
        }
    }

    function readFilterCache(db, url, callback) {
        var done = false;

        function finish(record) {
            if (done) return;
            done = true;
            callback(record);
        }

        if (!db) {
            finish(null);
            return;
        }

        try {
            var tx = db.transaction(FILTER_CACHE_STORE, 'readonly');
            var req = tx.objectStore(FILTER_CACHE_STORE).get(url);

            req.onsuccess = function () {
                var r = req.result;
                finish(r && typeof r.text === 'string' && r.text.length ? r : null);
            };
            req.onerror = function () { finish(null); };
            tx.onabort = function () { finish(null); };

            setTimeout(function () { finish(null); }, FILTER_CACHE_TIMEOUT);
        } catch (e) {
            finish(null);
        }
    }

    function writeFilterCache(db, url, text) {
        if (!db) return;

        try {
            var tx = db.transaction(FILTER_CACHE_STORE, 'readwrite');

            /* 容量不足などで失敗しても、ページ側へエラーを漏らさない */
            tx.onerror = function () {};
            tx.onabort = function () {};

            var putRequest = tx.objectStore(FILTER_CACHE_STORE).put({
                url: url,
                text: text,
                time: new Date().getTime()
            });

            putRequest.onerror = function () {};
        } catch (e) {}
    }

    var FILTER_CACHE_MAX_STALE = 14 * 24 * 60 * 60 * 1000;
    var FILTER_REFRESH_DELAY = 8000;
    var filterRefreshScheduled = {};

    /* 期限切れキャッシュを使った後、時間を置いてバックグラウンドで更新する */
    function scheduleFilterCacheRefresh(url) {
        if (filterRefreshScheduled[url]) return;
        if (typeof SLEX_httpGet !== 'function') return;

        filterRefreshScheduled[url] = true;

        setTimeout(function () {
            try {
                var text = SLEX_httpGet(url);

                if (typeof text === 'string' && text.length > 0) {
                    /* 待機中に接続を持ち続けないよう、書き込みの直前に開いて直後に閉じる */
                    openFilterCacheDb(function (db) {
                        if (!db) return;

                        writeFilterCache(db, url, text);
                        closeFilterCacheDb(db);
                    });
                }
            } catch (e) {}
        }, FILTER_REFRESH_DELAY);
    }

    /*
     * コールバックの引数: (text, note)
     * 1. 期限内のキャッシュ        → そのまま使用
     * 2. 期限切れ（14日以内）      → 先に使用し、あとでバックグラウンド更新
     * 3. キャッシュなし／古すぎる  → 同期取得（初回のみ）
     */
    function getFilterListText(db, url, callback) {
        readFilterCache(db, url, function (record) {
            var now = new Date().getTime();
            var age = record ? now - record.time : -1;

            if (record && age >= 0 && age < FILTER_CACHE_TTL) {
                callback(record.text, '・キャッシュ');
                return;
            }

            if (record && age >= 0 && age < FILTER_CACHE_MAX_STALE) {
                callback(record.text, '・キャッシュ（後で更新）');
                scheduleFilterCacheRefresh(url);
                return;
            }

            var text = '';
            var fetchError = false;

            if (typeof SLEX_httpGet === 'function') {
                try {
                    text = SLEX_httpGet(url);
                } catch (e) {
                    fetchError = true;
                }
            }

            if (typeof text === 'string' && text.length > 0) {
                writeFilterCache(db, url, text);
                callback(text, '');
                return;
            }

            if (record) {
                callback(record.text, '・古いキャッシュ');
                return;
            }

            callback(
                '',
                typeof SLEX_httpGet === 'function' ?
                    (fetchError ? '（例外）' : '') : '（SLEX_httpGetなし）'
            );
        });
    }

    /* 解析済みルールを反映し、通信フックを早めに有効化する */
    function applyNetworkRulesNow() {
        try {
            updateNetworkStatsFromParsed();
            installNetworkHooks();
            updateNetworkStatus();
        } catch (e) {}
    }

    function processEasyList(currentHost, easyListText, sourceNote, done) {
        sourceNote = sourceNote || '';

        function finish() {
            if (typeof done === 'function') done();
        }

        function onError() {
            easyListParsed = false;
            easyListCssInstalled = false;
            networkStats._easyListUnsupported = 0;
            easyListNetworkRules = [];
            easyListNetworkExceptions = [];

            setPanelStatus('easyList', 'mac-easylist-status', 'エラー');
            setPanelStatus('ruleStats', 'mac-rule-stats', 'エラー');
            setPanelStatus('appliedCss', 'mac-applied-css', 'エラー');

            finish();
        }

        if (!(typeof easyListText === 'string' && easyListText.length > 0)) {
            easyListParsed = false;
            easyListCssInstalled = false;

            setPanelStatus('easyList', 'mac-easylist-status', '取得失敗' + sourceNote);
            setPanelStatus('ruleStats', 'mac-rule-stats', '対象なし');
            setPanelStatus('appliedCss', 'mac-applied-css', '未適用');

            networkStats._easyListUnsupported = 0;
            easyListNetworkRules = [];
            easyListNetworkExceptions = [];

            finish();
            return;
        }

        try {
            setPanelStatus(
                'easyList',
                'mac-easylist-status',
                '取得成功（' + easyListText.length + '文字' + sourceNote + '）'
            );
            setPanelStatus('ruleStats', 'mac-rule-stats', '解析中...');

            parseFilterListBundleAsync(
                easyListText,
                'EasyList',
                currentHost,
                maxCssSelectors,
                function (easyBundle) {
                    if (!easyBundle) {
                        onError();
                        return;
                    }

                    try {
                        var parsed = easyBundle.cosmetic;
                        var easyNetwork = easyBundle.network;

                        easyListParsed = true;

                        setPanelStatus(
                            'ruleStats',
                            'mac-rule-stats',
                            'CSS ' + parsed.cssCount +
                            ' / 対象 ' + parsed.matchedCssCount +
                            ' / 例外 ' + parsed.exceptionCount +
                            '（対象 ' + parsed.matchedExceptionCount + '）'
                        );

                        var appliedCount = applyEasyListCss(parsed.selectors);

                        easyListCssInstalled =
                            appliedCount > 0 &&
                            isManagedStyleEffective(easyListStyleId);

                        setPanelStatus('appliedCss', 'mac-applied-css', appliedCount + '件');

                        filterStatus.ruleStats +=
                            ' / 優先 ' + parsed.specificCount +
                            ' / 共通 ' + parsed.generalCount;

                        setStatusText('mac-rule-stats', filterStatus.ruleStats);

                        easyListNetworkRules = easyNetwork.rules;
                        easyListNetworkExceptions = easyNetwork.exceptionRules;
                        networkStats._easyListUnsupported = easyNetwork.unsupported;

                        /* EasyPrivacyの解析を待たずに通信遮断を開始する */
                        applyNetworkRulesNow();
                    } catch (e) {
                        onError();
                        return;
                    }

                    finish();
                }
            );
        } catch (e) {
            onError();
        }
    }

    function processEasyPrivacy(currentHost, easyPrivacyText, sourceNote, done) {
        sourceNote = sourceNote || '';

        function finish() {
            if (typeof done === 'function') done();
        }

        function onError() {
            easyPrivacyFetched = false;
            easyPrivacyParsed = false;
            easyPrivacyCssInstalled = false;

            privacyNetworkRules = [];
            privacyNetworkExceptions = [];
            networkStats._privacyUnsupported = 0;

            setPanelStatus('privacy', 'mac-privacy-status', 'エラー');
            setPanelStatus('privacyCss', 'mac-privacy-css', 'エラー');

            finish();
        }

        if (!(typeof easyPrivacyText === 'string' && easyPrivacyText.length > 0)) {
            easyPrivacyFetched = false;
            easyPrivacyParsed = false;
            easyPrivacyCssInstalled = false;

            privacyNetworkRules = [];
            privacyNetworkExceptions = [];
            networkStats._privacyUnsupported = 0;

            setPanelStatus('privacy', 'mac-privacy-status', '取得失敗' + sourceNote);
            setPanelStatus('privacyCss', 'mac-privacy-css', '未適用');

            finish();
            return;
        }

        try {
            easyPrivacyFetched = true;

            setPanelStatus(
                'privacy',
                'mac-privacy-status',
                '取得成功（' + easyPrivacyText.length + '文字' + sourceNote + '）'
            );

            parseFilterListBundleAsync(
                easyPrivacyText,
                'EasyPrivacy',
                currentHost,
                maxPrivacySelectors,
                function (privacyBundle) {
                    if (!privacyBundle) {
                        onError();
                        return;
                    }

                    try {
                        var privacyParsed = privacyBundle.cosmetic;
                        var privacyNetwork = privacyBundle.network;

                        var privacyCount = applyPrivacyCss(privacyParsed.selectors);

                        easyPrivacyCssInstalled =
                            privacyCount > 0 &&
                            isManagedStyleEffective(privacyStyleId);

                        privacyNetworkRules = privacyNetwork.rules;
                        privacyNetworkExceptions = privacyNetwork.exceptionRules;
                        networkStats._privacyUnsupported = privacyNetwork.unsupported;

                        easyPrivacyParsed = true;

                        setPanelStatus('privacyCss', 'mac-privacy-css', privacyCount + '件');
                    } catch (e) {
                        onError();
                        return;
                    }

                    finish();
                }
            );
        } catch (e) {
            onError();
        }
    }

    function finalizeFilterInitialization() {
        updateNetworkStatsFromParsed();
        installNetworkHooks();
        updateNetworkStatus();

        setPanelStatus('siteCss', 'mac-site-css', siteAppliedCount + '件');
        setPanelStatus('elementCount', 'mac-element-count', '診断は手動更新');

        updateFilterPanel();
    }

    function loadFilters() {
        if (filtersLoaded) return;
        filtersLoaded = true;

        resetNetworkRuleDiagnostics();

        setPanelStatus('easyList', 'mac-easylist-status', '取得中...');
        setPanelStatus('privacy', 'mac-privacy-status', '取得中...');
        setPanelStatus('ruleStats', 'mac-rule-stats', '解析中...');
        setPanelStatus('appliedCss', 'mac-applied-css', '適用中...');
        setPanelStatus('privacyCss', 'mac-privacy-css', '適用中...');
        setPanelStatus('siteCss', 'mac-site-css', siteAppliedCount + '件');
        setPanelStatus('elementCount', 'mac-element-count', '診断は手動更新');

        var currentHost = getCurrentHost();
        var EASYLIST_URL = 'https://easylist.to/easylist/easylist.txt';
        var EASYPRIVACY_URL = 'https://easylist.to/easylist/easyprivacy.txt';

        openFilterCacheDb(function (db) {
            getFilterListText(db, EASYLIST_URL, function (listText, listNote) {
                processEasyList(currentHost, listText, listNote, function () {
                    setTimeout(function () {
                        getFilterListText(
                            db,
                            EASYPRIVACY_URL,
                            function (privacyText, privacyNote) {
                                /* 読み込みが済んだので接続を閉じる（解析中は保持しない） */
                                closeFilterCacheDb(db);

                                processEasyPrivacy(
                                    currentHost,
                                    privacyText,
                                    privacyNote,
                                    function () {
                                        setTimeout(function () {
                                            finalizeFilterInitialization();
                                        }, 30);
                                    }
                                );
                            }
                        );
                    }, 30);
                });
            });
        });
    }

    function createPanel() {
        if (document.getElementById(panelId) || !document.body) return;

        var panel = document.createElement('div');
        panel.id = panelId;

        panel.style.cssText = [
            'position:fixed',
            'right:20px',
            'bottom:95px',
            'z-index:2147483647',
            'width:310px',
            'max-height:75vh',
            'overflow-y:auto',
            'padding:15px',
            'background:#202124',
            'color:white',
            'border:1px solid #555',
            'border-radius:12px',
            'box-shadow:0 3px 12px rgba(0,0,0,0.5)',
            'font-size:13px',
            'line-height:1.7',
            'font-family:sans-serif',
            'display:none',
            'pointer-events:auto',
            'box-sizing:border-box'
        ].join(';');

        panel.innerHTML =
            '<div style="font-size:16px;font-weight:bold;margin-bottom:10px;">' +
            '⚙ MyAdCleaner v' + VERSION + '</div>' +
            '<div>状態：<span style="color:#4caf50;">UI動作中</span></div>' +
            '<div>適用範囲：<span id="mac-domain-status">全サイト共通</span></div>' +
            '<div>EasyList：<span id="mac-easylist-status">未取得</span></div>' +
            '<div>EasyPrivacy：<span id="mac-privacy-status">未取得</span></div>' +
            '<div>EasyList CSS：<span id="mac-applied-css">未適用</span></div>' +
            '<div>EasyPrivacy CSS：<span id="mac-privacy-css">未適用</span></div>' +
            '<div>サイト専用CSS：<span id="mac-site-css">未適用</span></div>' +
            '<div>ルール解析：<span id="mac-rule-stats">未解析</span></div>' +
            '<div>広告検出：<span id="mac-element-count">未集計</span></div>' +

            '<div style="margin-top:8px;padding:8px;background:#303134;border-radius:6px;">' +
            '<div style="font-weight:bold;">通信ルール</div>' +
            '<div id="mac-network-status">未解析</div>' +
            '<div id="mac-network-detail" style="font-size:11px;color:#cccccc;">判定 0 / 例外 0 / fetch 0 / XHR 0 / 要素 0 / Beacon 0</div>' +
            '<div style="font-size:10px;color:#bbbbbb;margin-top:4px;">fetch・XHR・動的に追加される要素・sendBeaconが対象です。</div>' +
            '<div style="margin-top:6px;">要素遮断（このサイト）：<span id="mac-element-block-status">ON</span> ' +
            '<button type="button" id="mac-element-block-toggle" style="display:inline-block;padding:4px 9px;margin-left:4px;background:#8d6e00;color:#ffffff;border:0;border-radius:5px;font-size:11px;cursor:pointer;">OFFにする</button></div>' +
            '<div style="font-size:10px;color:#bbbbbb;margin-top:4px;">表示が崩れるときはOFFにしてください。設定はこのサイトだけに保存され、すでに除去した要素は再読み込みで元に戻ります。</div>' +
            '</div>' +

            '<div style="margin-top:12px;padding-top:10px;border-top:1px solid #555;">' +
            '<div style="font-weight:bold;margin-bottom:6px;">POST・除外ドメイン条件テスト</div>' +
            '<div style="font-size:11px;color:#bbbbbb;margin-bottom:8px;">実際の通信を行わず、内部の条件判定処理を検証します。</div>' +
            '<div style="margin-bottom:8px;">' +
            '<button type="button" id="mac-condition-test-run" style="display:inline-block;padding:7px 10px;margin-right:5px;background:#1565c0;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">条件テストを実行</button>' +
            '<button type="button" id="mac-condition-test-copy" style="display:inline-block;padding:7px 10px;background:#16833b;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">結果をコピー</button>' +
            '</div>' +
            '<div id="mac-condition-test-status" style="font-size:11px;color:#dddddd;margin-bottom:7px;">条件テストは未実行です。</div>' +
            '<div id="mac-condition-test-copy-status" style="font-size:11px;color:#dddddd;margin-bottom:7px;">コピー未実行</div>' +
            '<textarea id="mac-condition-test-details" readonly spellcheck="false" autocapitalize="off" autocomplete="off" style="display:block;width:100%;height:260px;min-height:160px;box-sizing:border-box;padding:9px;margin:0;border:1px solid #aab0b6;border-radius:6px;background:#ffffff;color:#202124;-webkit-text-fill-color:#202124;font-family:monospace;font-size:11px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;overflow-y:auto;resize:vertical;user-select:text;-webkit-user-select:text;-webkit-touch-callout:default;touch-action:pan-y;pointer-events:auto;"></textarea>' +
            '<div style="font-size:10px;color:#bbbbbb;margin-top:6px;">※POST／GET条件とページ側ホストのドメイン条件を検証します。実通信の遮断テストではありません。</div>' +
            '</div>' +

            /* fetchテスト */
            '<div style="margin-top:12px;padding-top:10px;border-top:1px solid #555;">' +
            '<div style="font-weight:bold;margin-bottom:6px;">fetch通信遮断テスト</div>' +
            '<div style="font-size:11px;color:#bbbbbb;margin-bottom:8px;">外部通信を行わず、fetchフック経由でPOST／GETの遮断・許可を検証します。</div>' +
            '<div style="margin-bottom:8px;">' +
            '<button type="button" id="mac-fetch-test-run" style="display:inline-block;padding:7px 10px;margin-right:5px;background:#1565c0;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">fetchテストを実行</button>' +
            '<button type="button" id="mac-fetch-test-copy" style="display:inline-block;padding:7px 10px;background:#16833b;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">結果をコピー</button>' +
            '</div>' +
            '<div id="mac-fetch-test-status" style="font-size:11px;color:#dddddd;margin-bottom:7px;">fetchテストは未実行です。</div>' +
            '<div id="mac-fetch-test-copy-status" style="font-size:11px;color:#dddddd;margin-bottom:7px;">コピー未実行</div>' +
            '<textarea id="mac-fetch-test-details" readonly spellcheck="false" autocapitalize="off" autocomplete="off" style="display:block;width:100%;height:260px;min-height:160px;box-sizing:border-box;padding:9px;margin:0;border:1px solid #aab0b6;border-radius:6px;background:#ffffff;color:#202124;-webkit-text-fill-color:#202124;font-family:monospace;font-size:11px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;overflow-y:auto;resize:vertical;user-select:text;-webkit-user-select:text;-webkit-touch-callout:default;touch-action:pan-y;pointer-events:auto;"></textarea>' +
            '<div style="font-size:10px;color:#bbbbbb;margin-top:6px;">※遮断判定は実際のfetchフックを経由します。許可通信はテスト用応答に置き換えます。</div>' +
            '</div>' +

            '<div style="margin-top:12px;padding-top:10px;border-top:1px solid #555;">' +
            '<div style="font-weight:bold;margin-bottom:5px;">広告要素の詳細診断</div>' +
            '<div style="font-size:11px;color:#bbb;margin-bottom:7px;">診断は手動更新です。通常のページ表示中は全件検索しません。</div>' +
            '<div style="margin-bottom:8px;">' +
            '<button type="button" id="mac-diagnostic-refresh" style="display:inline-block;padding:7px 10px;margin-right:5px;background:#1565c0;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">診断を更新</button>' +
            '<button type="button" id="mac-diagnostic-copy" style="display:inline-block;padding:7px 10px;background:#16833b;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">診断結果をコピー</button>' +
            '</div>' +
            '<div id="mac-copy-status" style="font-size:11px;color:#dddddd;margin-bottom:7px;overflow-wrap:anywhere;">コピー未実行</div>' +
            '<textarea id="mac-diagnostic-details" readonly spellcheck="false" autocapitalize="off" autocomplete="off" style="display:block;width:100%;height:260px;min-height:160px;box-sizing:border-box;padding:9px;margin:0;border:1px solid #aab0b6;border-radius:6px;background:#ffffff;color:#202124;-webkit-text-fill-color:#202124;font-family:monospace;font-size:11px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;overflow-y:auto;resize:vertical;user-select:text;-webkit-user-select:text;-webkit-touch-callout:default;touch-action:pan-y;pointer-events:auto;"></textarea>' +
            '<div style="font-size:10px;color:#bbbbbb;margin-top:6px;">※広告候補は簡易推定です。</div>' +
            '</div>' +

            '<div style="margin-top:14px;padding-top:10px;border-top:1px solid #555;">' +
            '<div style="font-weight:bold;margin-bottom:6px;">自己診断</div>' +
            '<div style="font-size:11px;color:#bbbbbb;margin-bottom:8px;">初期化・取得・CSS・通信ルール・監視状態を確認します。</div>' +
            '<div style="margin-bottom:8px;">' +
            '<button type="button" id="mac-self-diagnostic-run" style="display:inline-block;padding:7px 10px;margin-right:5px;background:#1565c0;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">自己診断を実行</button>' +
            '<button type="button" id="mac-self-diagnostic-copy" style="display:inline-block;padding:7px 10px;background:#16833b;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">結果をコピー</button>' +
            '</div>' +
            '<div id="mac-self-diagnostic-status" style="font-size:11px;color:#dddddd;margin-bottom:7px;">自己診断は未実行です。</div>' +
            '<div id="mac-self-diagnostic-copy-status" style="font-size:11px;color:#dddddd;margin-bottom:7px;">コピー未実行</div>' +
            '<textarea id="mac-self-diagnostic-details" readonly spellcheck="false" autocapitalize="off" autocomplete="off" style="display:block;width:100%;height:240px;min-height:150px;box-sizing:border-box;padding:9px;margin:0;border:1px solid #aab0b6;border-radius:6px;background:#ffffff;color:#202124;-webkit-text-fill-color:#202124;font-family:monospace;font-size:11px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;overflow-y:auto;resize:vertical;user-select:text;-webkit-user-select:text;-webkit-touch-callout:default;touch-action:pan-y;pointer-events:auto;"></textarea>' +
            '<div style="font-size:10px;color:#bbbbbb;margin-top:6px;">※自己診断は内部状態の確認です。すべての通信遮断を保証するものではありません。</div>' +
            '</div>' +

            '<div style="margin-top:12px;text-align:right;">' +
            '<span id="mac-close-button" style="display:inline-block;padding:5px 14px;background:#444;border-radius:6px;cursor:pointer;">閉じる</span></div>';

        document.body.appendChild(panel);

        var textareas = [
            document.getElementById('mac-diagnostic-details'),
            document.getElementById('mac-self-diagnostic-details'),
            document.getElementById('mac-condition-test-details'),
            document.getElementById('mac-fetch-test-details')
        ];

        for (var i = 0; i < textareas.length; i++) {
            if (!textareas[i]) continue;

            textareas[i].setAttribute('readonly', 'readonly');

            var styles = [
                ['color', '#202124'],
                ['background-color', '#ffffff'],
                ['-webkit-text-fill-color', '#202124'],
                ['user-select', 'text'],
                ['-webkit-user-select', 'text'],
                ['pointer-events', 'auto']
            ];

            for (var j = 0; j < styles.length; j++) {
                textareas[i].style.setProperty(
                    styles[j][0], styles[j][1], 'important'
                );
            }
        }

        updateFilterPanel();
        updateElementBlockUi();

        document.getElementById('mac-element-block-toggle').addEventListener(
            'click',
            function () {
                setElementBlockEnabled(!elementBlockEnabled);
            }
        );

        document.getElementById('mac-close-button').addEventListener(
            'click',
            function () {
                panel.style.display = 'none';
            }
        );

        document.getElementById('mac-diagnostic-refresh').addEventListener(
            'click',
            function () {
                updateElementCount();
            }
        );

        document.getElementById('mac-diagnostic-copy').addEventListener(
            'click',
            copyDiagnosticText
        );

        document.getElementById('mac-condition-test-run').addEventListener(
            'click',
            runConditionTests
        );

        document.getElementById('mac-condition-test-copy').addEventListener(
            'click',
            copyConditionTestText
        );

        document.getElementById('mac-fetch-test-run').addEventListener(
            'click',
            runFetchHookTests
        );

        document.getElementById('mac-fetch-test-copy').addEventListener(
            'click',
            copyFetchTestText
        );

        document.getElementById('mac-self-diagnostic-run').addEventListener(
            'click',
            runSelfDiagnostic
        );

        document.getElementById('mac-self-diagnostic-copy').addEventListener(
            'click',
            copySelfDiagnosticText
        );

        setDiagnosticText(lastDiagnosticText);

        var conditionOutput = document.getElementById(
            'mac-condition-test-details'
        );

        if (conditionOutput) {
            conditionOutput.value = lastConditionTestText;
        }

        var fetchOutput = document.getElementById(
            'mac-fetch-test-details'
        );

        if (fetchOutput) {
            fetchOutput.value = lastFetchTestText;
        }
    }

    function showShield() {
        if (!document.body || document.getElementById(shieldId)) return;

        var button = document.createElement('div');
        button.id = shieldId;
        button.textContent = '⚙';

        button.style.cssText = [
            'position:fixed',
            'right:20px',
            'bottom:30px',
            'z-index:2147483647',
            'width:55px',
            'height:55px',
            'border-radius:50%',
            'background:#ffffff',
            'color:#202124',
            'font-size:26px',
            'font-weight:bold',
            'display:flex',
            'align-items:center',
            'justify-content:center',
            'box-shadow:0 2px 8px #000',
            'pointer-events:auto',
            'cursor:pointer'
        ].join(';');

        button.addEventListener('click', function () {
            createPanel();

            var panel = document.getElementById(panelId);

            if (panel) {
                if (panel.style.display === 'none') {
                    panel.style.display = 'block';
                    loadFilters();

                    if (!diagnosticInitialScanDone) {
                        scheduleElementCount();
                    }

                    updateNetworkStatus();
                } else {
                    panel.style.display = 'none';
                }
            }
        });

        document.body.appendChild(button);
    }

    function scheduleInitialFilterLoad() {
        if (filtersLoadScheduled) return;
        filtersLoadScheduled = true;

        setTimeout(function () {
            loadFilters();
        }, 100);
    }

    function initialize() {
        if (initialized || !document.body) return;

        /* 広告iframeなどのサブフレームでは何もしない */
        if (!isTopFrame) return;

        initialized = true;
        showShield();
        initializeSiteFilters();
        startObserver();
        scheduleInitialFilterLoad();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialize, false);
    } else {
        initialize();
    }

    setTimeout(initialize, 1000);
    setTimeout(initialize, 3000);

})();
