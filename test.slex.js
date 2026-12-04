// ==UserScript==
// @name        Simple AD Blocker - All Websites
// @namespace   custom.sleipnir
// @author      Custom
// @description 全サイト広告除去、EasyList・EasyPrivacy解析、通信遮断、広告診断
// @include     http://*
// @include     https://*
// @require api
// @version     1.9.8
// ==/UserScript==

(function () {
    'use strict';

    var VERSION = '1.9.8';
    var shieldId = 'sab-test-button';
    var panelId = 'sab-status-panel';
    var easyListStyleId = 'sab-applied-css-style';
    var privacyStyleId = 'sab-privacy-css-style';
    var siteStyleId = 'sleipnir-game-filter-combined-style';

    var maxCssSelectors = 3000;
    var maxPrivacySelectors = 2000;
    var maxDiagnosticElements = 40;
    var maxDiagnosticSelectors = 3;

    var filtersLoaded = false;
    var filtersLoadScheduled = false;
    var initialized = false;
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

    /* fetchテスト用 */
    var fetchTestMode = false;
    var fetchTestRunning = false;

    /* 通常のブロックルールと例外ルールを独立変数で管理 */
    var easyListNetworkRules = [];
    var privacyNetworkRules = [];
    var easyListNetworkExceptions = [];
    var privacyNetworkExceptions = [];

    var networkBlockRules = [];
    var networkExceptionRules = [];

    var networkBlockRuleIndex = {};
    var networkExceptionRuleIndex = {};
    var networkGenericBlockRules = [];
    var networkGenericExceptionRules = [];

    var SUPPORTED_RESOURCE_TYPES = [
        'script', 'image', 'stylesheet',
        'xmlhttprequest', 'subdocument',
        'font', 'media', 'object',
        'document', 'other'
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
        xhrBlocked: 0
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

    function hostMatchesDomain(currentHost, domain) {
        if (!currentHost || !domain) return false;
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

        if (document.getElementById(siteStyleId)) {
            return siteAppliedCount;
        }

        if (!selectors.length) return 0;

        var style = document.createElement('style');
        style.id = siteStyleId;
        style.type = 'text/css';
        style.appendChild(document.createTextNode(
            selectors.join(',') +
            '{display:none !important;visibility:hidden !important;}'
        ));

        (document.head || document.documentElement).appendChild(style);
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

        return !(
            selector.indexOf(':-abp-') !== -1 ||
            selector.indexOf(':has(') !== -1 ||
            selector.indexOf(':contains(') !== -1 ||
            selector.indexOf(':matches-css:') !== -1 ||
            selector.indexOf(':matches-css(') !== -1 ||
            selector.indexOf('{') !== -1 ||
            selector.indexOf('}') !== -1 ||
            selector.indexOf(';') !== -1 ||
            selector.indexOf('expression(') !== -1
        );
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

    function applyCssRules(selectors, styleId, limit) {
        if (!selectors || !selectors.length) {
            return { count: 0, installed: false, selectors: [] };
        }

        try {
            var parent = document.head || document.documentElement || document.body;
            if (!parent) return { count: 0, installed: false, selectors: [] };

            var oldStyle = document.getElementById(styleId);
            if (oldStyle && oldStyle.parentNode) {
                oldStyle.parentNode.removeChild(oldStyle);
            }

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

            var style = document.createElement('style');
            style.id = styleId;
            style.type = 'text/css';
            style.textContent = rules.join('\n');
            parent.appendChild(style);

            return {
                count: rules.length,
                installed: true,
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

    function ensureNetworkRuleRegex(rule) {
        if (!rule) return null;
        if (rule.regexCompiled) return rule.regex;

        rule.regexCompiled = true;
        rule.regex = convertNetworkPattern(rule.pattern, rule.matchCase);
        return rule.regex;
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
            if (init && typeof init === 'object' && init.__sabResourceType) {
                return normalizeResourceType(init.__sabResourceType);
            }

            if (input && typeof input === 'object' && typeof input.destination === 'string') {
                return mapDestinationToResourceType(input.destination);
            }
        } catch (e) {}

        return 'xmlhttprequest';
    }

    function inferResourceTypeFromXhr(xhr) {
        try {
            if (xhr && xhr.__sabResourceType) {
                return normalizeResourceType(xhr.__sabResourceType);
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

        var rule = {
            source: sourceName,
            pattern: pattern,
            regex: null,
            regexCompiled: false,
            exception: exception,
            positiveTypes: options.positiveTypes,
            negativeTypes: options.negativeTypes,
            positiveMethods: options.positiveMethods,
            negativeMethods: options.negativeMethods,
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

    function parseFilterListBundle(text, sourceName, targetHost, cssLimit) {
        var cosmetic = {
            cssCount: 0,
            matchedCssCount: 0,
            exceptionCount: 0,
            matchedExceptionCount: 0,
            specificCount: 0,
            generalCount: 0,
            selectors: []
        };

        var network = {
            parsed: 0,
            supported: 0,
            unsupported: 0,
            exceptions: 0,
            rules: [],
            exceptionRules: [],
            unsupportedCategories: {}
        };

        if (typeof text !== 'string' || !text.length) {
            return { cosmetic: cosmetic, network: network };
        }

        var lines = text.split(/\r?\n/);
        var exceptionMap = {};
        var specificMap = {};
        var generalMap = {};
        var specificSelectors = [];
        var generalSelectors = [];

        var i, line, markerIndex, domainPart, selectorPart;

        for (i = 0; i < lines.length; i++) {
            line = lines[i].trim();
            if (!line || line.charAt(0) === '!' || line.charAt(0) === '[') {
                continue;
            }

            markerIndex = line.indexOf('#@#');
            if (markerIndex !== -1) {
                cosmetic.exceptionCount++;
                domainPart = line.substring(0, markerIndex);
                selectorPart = line.substring(markerIndex + 3).trim();

                if (selectorPart && isDomainMatchedSimple(domainPart, targetHost)) {
                    exceptionMap['$' + selectorPart] = true;
                    cosmetic.matchedExceptionCount++;
                }
                continue;
            }

            markerIndex = line.indexOf('##');
            if (markerIndex !== -1) {
                cosmetic.cssCount++;
                domainPart = line.substring(0, markerIndex);
                selectorPart = line.substring(markerIndex + 2).trim();

                if (selectorPart && isDomainMatchedSimple(domainPart, targetHost)) {
                    cosmetic.matchedCssCount++;
                    if (isSafeSelector(selectorPart)) {
                        if (hasPositiveDomainMatch(domainPart, targetHost)) {
                            if (!specificMap['$' + selectorPart]) {
                                specificMap['$' + selectorPart] = true;
                                specificSelectors.push(selectorPart);
                            }
                        } else if (!generalMap['$' + selectorPart]) {
                            generalMap['$' + selectorPart] = true;
                            generalSelectors.push(selectorPart);
                        }
                    }
                }
                continue;
            }

            if (
                line.indexOf('#?#') !== -1 ||
                line.indexOf('#$#') !== -1
            ) {
                continue;
            }

            parseNetworkRuleLine(line, line, sourceName, network);
        }

        var finalized = finalizeCosmeticSelectors(
            exceptionMap,
            specificMap,
            generalMap,
            specificSelectors,
            generalSelectors,
            cssLimit
        );

        cosmetic.selectors = finalized.selectors;
        cosmetic.specificCount = finalized.specificCount;
        cosmetic.generalCount = finalized.generalCount;

        return {
            cosmetic: cosmetic,
            network: network
        };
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

    function isThirdPartyRequest(requestHost) {
        var initiatorHost = host || getCurrentHost();

        if (!requestHost || !initiatorHost) return false;
        if (requestHost === initiatorHost) return false;

        if (hostMatchesDomain(requestHost, initiatorHost)) return false;
        if (hostMatchesDomain(initiatorHost, requestHost)) return false;

        return true;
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
                regexCompiled: true,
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

        lines.push('Simple AD Blocker v' + VERSION);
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
            'sab-condition-test-details'
        );

        if (output) {
            output.value = lastConditionTestText;
        }

        var status = document.getElementById(
            'sab-condition-test-status'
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
            'sab-condition-test-details',
            'sab-condition-test-copy-status'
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
                'sab-fetch-test-details'
            );

            if (unavailableOutput) {
                unavailableOutput.value = lastFetchTestText;
            }

            setStatusText(
                'sab-fetch-test-status',
                '実行不可：fetchフックが未導入です'
            );
            return;
        }

        fetchTestRunning = true;

        var runButton = document.getElementById('sab-fetch-test-run');
        if (runButton) {
            runButton.disabled = true;
            runButton.textContent = 'テスト実行中...';
        }

        setStatusText('sab-fetch-test-status', 'テスト実行中...');

        var savedBlockRules = networkBlockRules;
        var savedExceptionRules = networkExceptionRules;
        var savedBlockIndex = networkBlockRuleIndex;
        var savedExceptionIndex = networkExceptionRuleIndex;
        var savedGenericBlockRules = networkGenericBlockRules;
        var savedGenericExceptionRules = networkGenericExceptionRules;
        var savedFetchTestMode = fetchTestMode;

        var savedStats = {};

        for (var key in networkStats) {
            if (Object.prototype.hasOwnProperty.call(networkStats, key)) {
                savedStats[key] = networkStats[key];
            }
        }

        var testUrl = 'https://fetch-test.invalid/sab-test';
        var restored = false;

        lines.push('Simple AD Blocker v' + VERSION);
        lines.push('fetch通信遮断テスト');
        lines.push('実行日時：' + new Date().toLocaleString());
        lines.push('テストURL：' + testUrl);
        lines.push('実際の外部通信：なし');
        lines.push('');

        function restoreTestState() {
            if (restored) return;
            restored = true;

            networkBlockRules = savedBlockRules;
            networkExceptionRules = savedExceptionRules;
            networkBlockRuleIndex = savedBlockIndex;
            networkExceptionRuleIndex = savedExceptionIndex;
            networkGenericBlockRules = savedGenericBlockRules;
            networkGenericExceptionRules = savedGenericExceptionRules;

            for (var name in savedStats) {
                if (Object.prototype.hasOwnProperty.call(savedStats, name)) {
                    networkStats[name] = savedStats[name];
                }
            }

            fetchTestMode = savedFetchTestMode;

            updateNetworkStatus();
        }

        function setTestRule(method) {
            var parsed = parseNetworkRules(
                '||fetch-test.invalid/sab-test^$xmlhttprequest,method=' +
                method,
                'fetch-test'
            );

            if (!parsed.rules || parsed.rules.length !== 1) {
                throw new Error(
                    method + '用のテストルールを作成できませんでした。'
                );
            }

            networkBlockRules = parsed.rules;
            networkExceptionRules = [];

            rebuildNetworkRuleIndex();
        }

        function runOneTest(name, method, expectedBlocked) {
            return new Promise(function (resolve, reject) {
                var requestPromise;

                try {
                    requestPromise = window.fetch(testUrl, {
                        method: method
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
                        response.__sabFetchTestAllowed === true;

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
                            'Simple AD Blocker: blocked by filter'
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

            restoreTestState();

            lastFetchTestText = lines.join('\n');

            var output = document.getElementById(
                'sab-fetch-test-details'
            );

            if (output) {
                output.value = lastFetchTestText;
            }

            var status = document.getElementById(
                'sab-fetch-test-status'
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

        fetchTestMode = true;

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
                'sab-fetch-test-details'
            );

            if (output) {
                output.value = lastFetchTestText;
            }

            setStatusText(
                'sab-fetch-test-status',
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
            'sab-fetch-test-details',
            'sab-fetch-test-copy-status'
        );
    }

    function addRuleToIndex(index, genericList, rule) {
        if (!rule.hostKey) {
            genericList.push(rule);
            return;
        }

        if (!index[rule.hostKey]) index[rule.hostKey] = [];
        index[rule.hostKey].push(rule);
    }

    function rebuildNetworkRuleIndex() {
        networkBlockRuleIndex = {};
        networkExceptionRuleIndex = {};
        networkGenericBlockRules = [];
        networkGenericExceptionRules = [];

        for (var i = 0; i < networkBlockRules.length; i++) {
            addRuleToIndex(
                networkBlockRuleIndex,
                networkGenericBlockRules,
                networkBlockRules[i]
            );
        }

        for (i = 0; i < networkExceptionRules.length; i++) {
            addRuleToIndex(
                networkExceptionRuleIndex,
                networkGenericExceptionRules,
                networkExceptionRules[i]
            );
        }
    }

    function collectCandidateRulesInto(targetList, requestHost, index, genericRules) {
        var i, j, key, rules;

        for (i = 0; i < genericRules.length; i++) {
            targetList.push(genericRules[i]);
        }

        if (!requestHost) return targetList;

        var parts = requestHost.toLowerCase().split('.');

        for (i = 0; i < parts.length; i++) {
            key = parts.slice(i).join('.');
            rules = index[key];

            if (rules) {
                for (j = 0; j < rules.length; j++) {
                    targetList.push(rules[j]);
                }
            }
        }

        return targetList;
    }

    function getCandidateRules(requestHost, index, genericRules) {
        return collectCandidateRulesInto([], requestHost, index, genericRules);
    }

    function shouldBlockRequest(requestUrl, resourceType, requestMethod) {
        if (!requestUrl) return false;

        requestMethod = normalizeRequestMethod(requestMethod);
        var normalizedType = normalizeResourceType(resourceType);

        networkStats.checked++;

        var requestHost = getHostFromUrl(requestUrl);
        if (!requestHost) return false;

        /* 1. 例外ルールを最優先で評価 */
        var exceptionCandidates = collectCandidateRulesInto(
            [],
            requestHost,
            networkExceptionRuleIndex,
            networkGenericExceptionRules
        );

        var i;
        for (i = 0; i < exceptionCandidates.length; i++) {
            if (doesNetworkRuleMatch(
                exceptionCandidates[i],
                requestUrl,
                requestHost,
                normalizedType,
                requestMethod
            )) {
                networkStats.exceptions++;
                return false;
            }
        }

        /* 2. 通常のブロックルールを評価 */
        var blockCandidates = collectCandidateRulesInto(
            [],
            requestHost,
            networkBlockRuleIndex,
            networkGenericBlockRules
        );

        for (i = 0; i < blockCandidates.length; i++) {
            if (doesNetworkRuleMatch(
                blockCandidates[i],
                requestUrl,
                requestHost,
                normalizedType,
                requestMethod
            )) {
                networkStats.blocked++;
                return true;
            }
        }

        return false;
    }

    function updateNetworkStatus() {
        var value =
            '対応 ' + networkStats.supported +
            ' / 未対応 ' + networkStats.unsupported +
            ' / 遮断 ' + networkStats.blocked;

        filterStatus.network = value;

        if (!document.getElementById(panelId)) return;

        setStatusText('sab-network-status', value);
        setStatusText(
            'sab-network-detail',
            '判定 ' + networkStats.checked +
            ' / 例外 ' + networkStats.exceptions +
            ' / fetch ' + networkStats.fetchBlocked +
            ' / XHR ' + networkStats.xhrBlocked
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
                var requestUrl = '';
                var requestMethod = 'GET';
                var resourceType = 'xmlhttprequest';

                try {
                    if (typeof input === 'string') {
                        requestUrl = input;
                    } else if (input && input.url) {
                        requestUrl = input.url;

                        if (input.method) {
                            requestMethod = input.method;
                        }
                    }

                    if (init && init.method) {
                        requestMethod = init.method;
                    }

                    resourceType = inferResourceTypeFromFetch(input, init);
                } catch (e) {}

                requestUrl = resolveRequestUrl(requestUrl);
                requestMethod = normalizeRequestMethod(requestMethod);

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
                        new TypeError('Simple AD Blocker: blocked by filter')
                    );
                }

                /*
                 * テストモードでは許可された通信を模擬応答に置き換える。
                 * この分岐は通常の遮断判定より後にあるため、
                 * 遮断対象は通常どおり拒否される。
                 */
                if (fetchTestMode) {
                    return Promise.resolve({
                        __sabFetchTestAllowed: true
                    });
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
                this.__sabRequestUrl = resolveRequestUrl(url);
                this.__sabRequestMethod = normalizeRequestMethod(method);
                this.__sabResourceType = normalizeResourceType(
                    this.__sabResourceType || 'xmlhttprequest'
                );
                this.__sabBlocked = false;
                return nativeOpen.apply(this, arguments);
            };

            prototype.send = function () {
                var requestUrl = this.__sabRequestUrl || '';
                var requestMethod = this.__sabRequestMethod || 'GET';
                var resourceType = inferResourceTypeFromXhr(this);

                if (
                    requestUrl &&
                    shouldBlockRequest(
                        requestUrl,
                        resourceType,
                        requestMethod
                    )
                ) {
                    this.__sabBlocked = true;
                    networkStats.xhrBlocked++;

                    try {
                        this.abort();
                    } catch (e) {}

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

    function installNetworkHooks() {
        fetchHookInstalled = installFetchHook();
        xhrHookInstalled = installXhrHook();
        networkHooksInstalled = fetchHookInstalled || xhrHookInstalled;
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

        var output = document.getElementById('sab-diagnostic-details');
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
        var status = document.getElementById('sab-copy-status');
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
            'sab-diagnostic-details',
            'sab-copy-status'
        );
    }

    function setSelfDiagnosticStatus(message, color) {
        var status = document.getElementById('sab-self-diagnostic-status');
        if (!status) return;

        status.textContent = message;
        status.style.color = color || '#dddddd';
    }

    function setSelfDiagnosticCopyStatus(message, color) {
        var status = document.getElementById('sab-self-diagnostic-copy-status');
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

        lines.push('Simple AD Blocker v' + VERSION);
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

        var easyListStyle = document.getElementById(easyListStyleId);
        addResult('EasyList CSS適用',
            easyListCssInstalled && !!easyListStyle && easyListAppliedCount > 0,
            easyListAppliedCount + '件');

        addResult('EasyPrivacy取得', easyPrivacyFetched, filterStatus.privacy);
        addResult('EasyPrivacy解析', easyPrivacyParsed,
            easyPrivacyParsed ? 'CSS・通信ルールの解析が完了しています' : '解析未完了');

        var privacyStyle = document.getElementById(privacyStyleId);
        addResult('EasyPrivacy CSS適用',
            easyPrivacyCssInstalled && !!privacyStyle && privacyAppliedCount > 0,
            privacyAppliedCount + '件');

        addResult('通信ルール解析', networkStats.supported > 0,
            '対応 ' + networkStats.supported +
            ' / 未対応 ' + networkStats.unsupported);

        addResult('通信ルール索引',
            !!networkBlockRuleIndex && !!networkExceptionRuleIndex,
            'ドメイン別索引を構築済み');

        addResult('fetchフック', fetchHookInstalled,
            fetchHookInstalled ? 'fetch通信を判定可能です' : '利用できないか、設定できません');

        addResult('XMLHttpRequestフック', xhrHookInstalled,
            xhrHookInstalled ? 'XHR通信を判定可能です' : '利用できないか、設定できません');

        addResult('通信遮断', null,
            'fetch・XHRが対象です。画像・iframe等のブラウザ内部通信は対象外です');

        addResult('MutationObserver', observerStarted && !!observer,
            observerStarted && observer ? 'DOM監視を開始しています' : '監視が開始されていません');

        addResult('広告診断欄',
            !!document.getElementById('sab-diagnostic-details'),
            '広告診断表示欄');

        addResult('広告診断コピー機能',
            !!document.getElementById('sab-diagnostic-copy'),
            'コピー操作ボタン');

        addResult('自己診断表示欄',
            !!document.getElementById('sab-self-diagnostic-details'),
            '自己診断表示欄');

        addResult('条件テスト欄',
            !!document.getElementById('sab-condition-test-details'),
            'POST・除外ドメイン条件テスト表示欄');

        addResult('fetchテスト欄',
            !!document.getElementById('sab-fetch-test-details'),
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

        var output = document.getElementById('sab-self-diagnostic-details');
        if (output) output.value = lastSelfDiagnosticText;

        setSelfDiagnosticStatus(
            '正常 ' + passed + ' / 異常 ' + failed + ' / 情報 ' + info,
            failed > 0 ? '#ff7777' : '#8be28b'
        );
    }

    function copySelfDiagnosticText() {
        copyText(
            lastSelfDiagnosticText,
            'sab-self-diagnostic-details',
            'sab-self-diagnostic-copy-status'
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

        setPanelStatus('elementCount', 'sab-element-count', value);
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
            showShield();
        }, updateDelay);
    }

    function startObserver() {
        if (observerStarted || !document.documentElement) return;
        if (typeof MutationObserver === 'undefined') return;

        observerStarted = true;

        observer = new MutationObserver(function (mutations) {
            var changed = false;
            var i, j, mutation, node;

            for (i = 0; i < mutations.length; i++) {
                mutation = mutations[i];
                if (mutation.type !== 'childList') continue;

                for (j = 0; j < mutation.addedNodes.length; j++) {
                    node = mutation.addedNodes[j];

                    if (!node || node.nodeType !== 1) continue;
                    if (isOwnStyleNode(node)) continue;

                    changed = true;
                    if (isTargetDomain) cleanAdSpaceInNode(node);
                }
            }

            if (changed) scheduleUpdate();
        });

        observer.observe(document.documentElement, {
            childList: true,
            subtree: true
        });
    }

    function initializeSiteFilters() {
        applySiteFilters();
    }

    function updateFilterPanel() {
        setStatusText('sab-domain-status', filterStatus.domain);
        setStatusText('sab-easylist-status', filterStatus.easyList);
        setStatusText('sab-privacy-status', filterStatus.privacy);
        setStatusText('sab-rule-stats', filterStatus.ruleStats);
        setStatusText('sab-applied-css', filterStatus.appliedCss);
        setStatusText('sab-privacy-css', filterStatus.privacyCss);
        setStatusText('sab-site-css', filterStatus.siteCss);
        setStatusText('sab-element-count', filterStatus.elementCount);
        setStatusText('sab-network-status', filterStatus.network);
    }

    function processEasyList(currentHost) {
        var easyListText = '';

        try {
            easyListText = SLEX_httpGet(
                'https://easylist.to/easylist/easylist.txt'
            );

            if (typeof easyListText === 'string' && easyListText.length > 0) {
                setPanelStatus(
                    'easyList',
                    'sab-easylist-status',
                    '取得成功（' + easyListText.length + '文字）'
                );

                var easyBundle = parseFilterListBundle(
                    easyListText,
                    'EasyList',
                    currentHost,
                    maxCssSelectors
                );
                var parsed = easyBundle.cosmetic;
                var easyNetwork = easyBundle.network;

                easyListParsed = true;

                setPanelStatus(
                    'ruleStats',
                    'sab-rule-stats',
                    'CSS ' + parsed.cssCount +
                    ' / 対象 ' + parsed.matchedCssCount +
                    ' / 例外 ' + parsed.exceptionCount +
                    '（対象 ' + parsed.matchedExceptionCount + '）'
                );

                var appliedCount = applyEasyListCss(parsed.selectors);

                easyListCssInstalled =
                    appliedCount > 0 &&
                    !!document.getElementById(easyListStyleId);

                setPanelStatus('appliedCss', 'sab-applied-css', appliedCount + '件');

                filterStatus.ruleStats +=
                    ' / 優先 ' + parsed.specificCount +
                    ' / 共通 ' + parsed.generalCount;

                setStatusText('sab-rule-stats', filterStatus.ruleStats);

                easyListNetworkRules = easyNetwork.rules;
                easyListNetworkExceptions = easyNetwork.exceptionRules;
                networkStats._easyListUnsupported = easyNetwork.unsupported;
            } else {
                easyListParsed = false;
                easyListCssInstalled = false;

                setPanelStatus('easyList', 'sab-easylist-status', '取得失敗');
                setPanelStatus('ruleStats', 'sab-rule-stats', '対象なし');
                setPanelStatus('appliedCss', 'sab-applied-css', '未適用');

                networkStats._easyListUnsupported = 0;
                easyListNetworkRules = [];
                easyListNetworkExceptions = [];
            }
        } catch (e) {
            easyListParsed = false;
            easyListCssInstalled = false;
            networkStats._easyListUnsupported = 0;
            easyListNetworkRules = [];
            easyListNetworkExceptions = [];

            setPanelStatus('easyList', 'sab-easylist-status', 'エラー');
            setPanelStatus('ruleStats', 'sab-rule-stats', 'エラー');
            setPanelStatus('appliedCss', 'sab-applied-css', 'エラー');
        }
    }

    function processEasyPrivacy(currentHost) {
        var easyPrivacyText = '';

        try {
            easyPrivacyText = SLEX_httpGet(
                'https://easylist.to/easylist/easyprivacy.txt'
            );

            if (typeof easyPrivacyText === 'string' && easyPrivacyText.length > 0) {
                easyPrivacyFetched = true;

                setPanelStatus(
                    'privacy',
                    'sab-privacy-status',
                    '取得成功（' + easyPrivacyText.length + '文字）'
                );

                var privacyBundle = parseFilterListBundle(
                    easyPrivacyText,
                    'EasyPrivacy',
                    currentHost,
                    maxPrivacySelectors
                );
                var privacyParsed = privacyBundle.cosmetic;
                var privacyNetwork = privacyBundle.network;

                var privacyCount = applyPrivacyCss(privacyParsed.selectors);

                easyPrivacyCssInstalled =
                    privacyCount > 0 &&
                    !!document.getElementById(privacyStyleId);

                privacyNetworkRules = privacyNetwork.rules;
                privacyNetworkExceptions = privacyNetwork.exceptionRules;
                networkStats._privacyUnsupported = privacyNetwork.unsupported;

                easyPrivacyParsed = true;

                setPanelStatus('privacyCss', 'sab-privacy-css', privacyCount + '件');
            } else {
                easyPrivacyFetched = false;
                easyPrivacyParsed = false;
                easyPrivacyCssInstalled = false;

                privacyNetworkRules = [];
                privacyNetworkExceptions = [];
                networkStats._privacyUnsupported = 0;

                setPanelStatus('privacy', 'sab-privacy-status', '取得失敗');
                setPanelStatus('privacyCss', 'sab-privacy-css', '未適用');
            }
        } catch (e) {
            easyPrivacyFetched = false;
            easyPrivacyParsed = false;
            easyPrivacyCssInstalled = false;

            privacyNetworkRules = [];
            privacyNetworkExceptions = [];
            networkStats._privacyUnsupported = 0;

            setPanelStatus('privacy', 'sab-privacy-status', 'エラー');
            setPanelStatus('privacyCss', 'sab-privacy-css', 'エラー');
        }
    }

    function finalizeFilterInitialization() {
        updateNetworkStatsFromParsed();
        installNetworkHooks();
        updateNetworkStatus();

        setPanelStatus('siteCss', 'sab-site-css', siteAppliedCount + '件');
        setPanelStatus('elementCount', 'sab-element-count', '診断は手動更新');

        updateFilterPanel();
    }

    function loadFilters() {
        if (filtersLoaded) return;
        filtersLoaded = true;

        resetNetworkRuleDiagnostics();

        setPanelStatus('easyList', 'sab-easylist-status', '取得中...');
        setPanelStatus('privacy', 'sab-privacy-status', '取得中...');
        setPanelStatus('ruleStats', 'sab-rule-stats', '解析中...');
        setPanelStatus('appliedCss', 'sab-applied-css', '適用中...');
        setPanelStatus('privacyCss', 'sab-privacy-css', '適用中...');
        setPanelStatus('siteCss', 'sab-site-css', siteAppliedCount + '件');
        setPanelStatus('elementCount', 'sab-element-count', '診断は手動更新');

        if (typeof SLEX_httpGet !== 'function') {
            setPanelStatus('easyList', 'sab-easylist-status', '取得不可：SLEX_httpGetなし');
            setPanelStatus('privacy', 'sab-privacy-status', '取得不可：SLEX_httpGetなし');
            return;
        }

        var currentHost = getCurrentHost();

        processEasyList(currentHost);

        setTimeout(function () {
            processEasyPrivacy(currentHost);

            setTimeout(function () {
                finalizeFilterInitialization();
            }, 30);
        }, 30);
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
            '⚙ Simple AD Blocker v' + VERSION + '</div>' +
            '<div>状態：<span style="color:#4caf50;">UI動作中</span></div>' +
            '<div>適用範囲：<span id="sab-domain-status">全サイト共通</span></div>' +
            '<div>EasyList：<span id="sab-easylist-status">未取得</span></div>' +
            '<div>EasyPrivacy：<span id="sab-privacy-status">未取得</span></div>' +
            '<div>EasyList CSS：<span id="sab-applied-css">未適用</span></div>' +
            '<div>EasyPrivacy CSS：<span id="sab-privacy-css">未適用</span></div>' +
            '<div>サイト専用CSS：<span id="sab-site-css">未適用</span></div>' +
            '<div>ルール解析：<span id="sab-rule-stats">未解析</span></div>' +
            '<div>広告検出：<span id="sab-element-count">未集計</span></div>' +

            '<div style="margin-top:8px;padding:8px;background:#303134;border-radius:6px;">' +
            '<div style="font-weight:bold;">通信ルール</div>' +
            '<div id="sab-network-status">未解析</div>' +
            '<div id="sab-network-detail" style="font-size:11px;color:#cccccc;">判定 0 / 例外 0 / fetch 0 / XHR 0</div>' +
            '<div style="font-size:10px;color:#bbbbbb;margin-top:4px;">fetch・XHRが対象です。画像・iframe等は対象外です。</div>' +
            '</div>' +

            '<div style="margin-top:12px;padding-top:10px;border-top:1px solid #555;">' +
            '<div style="font-weight:bold;margin-bottom:6px;">POST・除外ドメイン条件テスト</div>' +
            '<div style="font-size:11px;color:#bbbbbb;margin-bottom:8px;">実際の通信を行わず、内部の条件判定処理を検証します。</div>' +
            '<div style="margin-bottom:8px;">' +
            '<button type="button" id="sab-condition-test-run" style="display:inline-block;padding:7px 10px;margin-right:5px;background:#1565c0;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">条件テストを実行</button>' +
            '<button type="button" id="sab-condition-test-copy" style="display:inline-block;padding:7px 10px;background:#16833b;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">結果をコピー</button>' +
            '</div>' +
            '<div id="sab-condition-test-status" style="font-size:11px;color:#dddddd;margin-bottom:7px;">条件テストは未実行です。</div>' +
            '<div id="sab-condition-test-copy-status" style="font-size:11px;color:#dddddd;margin-bottom:7px;">コピー未実行</div>' +
            '<textarea id="sab-condition-test-details" readonly spellcheck="false" autocapitalize="off" autocomplete="off" style="display:block;width:100%;height:260px;min-height:160px;box-sizing:border-box;padding:9px;margin:0;border:1px solid #aab0b6;border-radius:6px;background:#ffffff;color:#202124;-webkit-text-fill-color:#202124;font-family:monospace;font-size:11px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;overflow-y:auto;resize:vertical;user-select:text;-webkit-user-select:text;-webkit-touch-callout:default;touch-action:pan-y;pointer-events:auto;"></textarea>' +
            '<div style="font-size:10px;color:#bbbbbb;margin-top:6px;">※POST／GET条件とページ側ホストのドメイン条件を検証します。実通信の遮断テストではありません。</div>' +
            '</div>' +

            /* fetchテスト */
            '<div style="margin-top:12px;padding-top:10px;border-top:1px solid #555;">' +
            '<div style="font-weight:bold;margin-bottom:6px;">fetch通信遮断テスト</div>' +
            '<div style="font-size:11px;color:#bbbbbb;margin-bottom:8px;">外部通信を行わず、fetchフック経由でPOST／GETの遮断・許可を検証します。</div>' +
            '<div style="margin-bottom:8px;">' +
            '<button type="button" id="sab-fetch-test-run" style="display:inline-block;padding:7px 10px;margin-right:5px;background:#1565c0;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">fetchテストを実行</button>' +
            '<button type="button" id="sab-fetch-test-copy" style="display:inline-block;padding:7px 10px;background:#16833b;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">結果をコピー</button>' +
            '</div>' +
            '<div id="sab-fetch-test-status" style="font-size:11px;color:#dddddd;margin-bottom:7px;">fetchテストは未実行です。</div>' +
            '<div id="sab-fetch-test-copy-status" style="font-size:11px;color:#dddddd;margin-bottom:7px;">コピー未実行</div>' +
            '<textarea id="sab-fetch-test-details" readonly spellcheck="false" autocapitalize="off" autocomplete="off" style="display:block;width:100%;height:260px;min-height:160px;box-sizing:border-box;padding:9px;margin:0;border:1px solid #aab0b6;border-radius:6px;background:#ffffff;color:#202124;-webkit-text-fill-color:#202124;font-family:monospace;font-size:11px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;overflow-y:auto;resize:vertical;user-select:text;-webkit-user-select:text;-webkit-touch-callout:default;touch-action:pan-y;pointer-events:auto;"></textarea>' +
            '<div style="font-size:10px;color:#bbbbbb;margin-top:6px;">※遮断判定は実際のfetchフックを経由します。許可通信はテスト用応答に置き換えます。</div>' +
            '</div>' +

            '<div style="margin-top:12px;padding-top:10px;border-top:1px solid #555;">' +
            '<div style="font-weight:bold;margin-bottom:5px;">広告要素の詳細診断</div>' +
            '<div style="font-size:11px;color:#bbb;margin-bottom:7px;">診断は手動更新です。通常のページ表示中は全件検索しません。</div>' +
            '<div style="margin-bottom:8px;">' +
            '<button type="button" id="sab-diagnostic-refresh" style="display:inline-block;padding:7px 10px;margin-right:5px;background:#1565c0;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">診断を更新</button>' +
            '<button type="button" id="sab-diagnostic-copy" style="display:inline-block;padding:7px 10px;background:#16833b;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">診断結果をコピー</button>' +
            '</div>' +
            '<div id="sab-copy-status" style="font-size:11px;color:#dddddd;margin-bottom:7px;overflow-wrap:anywhere;">コピー未実行</div>' +
            '<textarea id="sab-diagnostic-details" readonly spellcheck="false" autocapitalize="off" autocomplete="off" style="display:block;width:100%;height:260px;min-height:160px;box-sizing:border-box;padding:9px;margin:0;border:1px solid #aab0b6;border-radius:6px;background:#ffffff;color:#202124;-webkit-text-fill-color:#202124;font-family:monospace;font-size:11px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;overflow-y:auto;resize:vertical;user-select:text;-webkit-user-select:text;-webkit-touch-callout:default;touch-action:pan-y;pointer-events:auto;"></textarea>' +
            '<div style="font-size:10px;color:#bbbbbb;margin-top:6px;">※広告候補は簡易推定です。</div>' +
            '</div>' +

            '<div style="margin-top:14px;padding-top:10px;border-top:1px solid #555;">' +
            '<div style="font-weight:bold;margin-bottom:6px;">自己診断</div>' +
            '<div style="font-size:11px;color:#bbbbbb;margin-bottom:8px;">初期化・取得・CSS・通信ルール・監視状態を確認します。</div>' +
            '<div style="margin-bottom:8px;">' +
            '<button type="button" id="sab-self-diagnostic-run" style="display:inline-block;padding:7px 10px;margin-right:5px;background:#1565c0;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">自己診断を実行</button>' +
            '<button type="button" id="sab-self-diagnostic-copy" style="display:inline-block;padding:7px 10px;background:#16833b;color:#ffffff;border:0;border-radius:5px;font-size:12px;cursor:pointer;">結果をコピー</button>' +
            '</div>' +
            '<div id="sab-self-diagnostic-status" style="font-size:11px;color:#dddddd;margin-bottom:7px;">自己診断は未実行です。</div>' +
            '<div id="sab-self-diagnostic-copy-status" style="font-size:11px;color:#dddddd;margin-bottom:7px;">コピー未実行</div>' +
            '<textarea id="sab-self-diagnostic-details" readonly spellcheck="false" autocapitalize="off" autocomplete="off" style="display:block;width:100%;height:240px;min-height:150px;box-sizing:border-box;padding:9px;margin:0;border:1px solid #aab0b6;border-radius:6px;background:#ffffff;color:#202124;-webkit-text-fill-color:#202124;font-family:monospace;font-size:11px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;overflow-y:auto;resize:vertical;user-select:text;-webkit-user-select:text;-webkit-touch-callout:default;touch-action:pan-y;pointer-events:auto;"></textarea>' +
            '<div style="font-size:10px;color:#bbbbbb;margin-top:6px;">※自己診断は内部状態の確認です。すべての通信遮断を保証するものではありません。</div>' +
            '</div>' +

            '<div style="margin-top:12px;text-align:right;">' +
            '<span id="sab-close-button" style="display:inline-block;padding:5px 14px;background:#444;border-radius:6px;cursor:pointer;">閉じる</span></div>';

        document.body.appendChild(panel);

        var textareas = [
            document.getElementById('sab-diagnostic-details'),
            document.getElementById('sab-self-diagnostic-details'),
            document.getElementById('sab-condition-test-details'),
            document.getElementById('sab-fetch-test-details')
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

        document.getElementById('sab-close-button').addEventListener(
            'click',
            function () {
                panel.style.display = 'none';
            }
        );

        document.getElementById('sab-diagnostic-refresh').addEventListener(
            'click',
            function () {
                updateElementCount();
            }
        );

        document.getElementById('sab-diagnostic-copy').addEventListener(
            'click',
            copyDiagnosticText
        );

        document.getElementById('sab-condition-test-run').addEventListener(
            'click',
            runConditionTests
        );

        document.getElementById('sab-condition-test-copy').addEventListener(
            'click',
            copyConditionTestText
        );

        document.getElementById('sab-fetch-test-run').addEventListener(
            'click',
            runFetchHookTests
        );

        document.getElementById('sab-fetch-test-copy').addEventListener(
            'click',
            copyFetchTestText
        );

        document.getElementById('sab-self-diagnostic-run').addEventListener(
            'click',
            runSelfDiagnostic
        );

        document.getElementById('sab-self-diagnostic-copy').addEventListener(
            'click',
            copySelfDiagnosticText
        );

        setDiagnosticText(lastDiagnosticText);

        var conditionOutput = document.getElementById(
            'sab-condition-test-details'
        );

        if (conditionOutput) {
            conditionOutput.value = lastConditionTestText;
        }

        var fetchOutput = document.getElementById(
            'sab-fetch-test-details'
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
        }, 500);
    }

    function initialize() {
        if (initialized || !document.body) return;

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
