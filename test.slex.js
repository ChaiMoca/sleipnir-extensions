// ==UserScript==
// @name        MyAdCleaner Lite
// @namespace   custom.sleipnir
// @author      666
// @description Game8・GameWith専用広告除去＆通信削減（軽量最適化版）
// @include     https://game8.jp/*
// @include     https://*.game8.jp/*
// @include     https://gamewith.jp/*
// @include     https://*.gamewith.jp/*
// @run-at      document-start
// @version     1.6.0
// ==/UserScript==

(function () {
    'use strict';

    if (window.top !== window.self) return;

    var gw = /gamewith\.jp$/i.test(location.hostname);

    /* ===== 0. 通信遮断 ===== */

    var RE = new RegExp('(^|\\.)(' + (
        'googlesyndication.com doubleclick.net adservice.google.com criteo.com criteo.net ' +
        'rubiconproject.com pubmatic.com openx.net adnxs.com amazon-adsystem.com geniee.jp ' +
        'gsspcln.jp fluct.jp adingo.jp microad.jp microad.net nend.net imobile.co.jp ' +
        'i-mobile.co.jp tapjoy.com smaato.net teads.tv outbrain.com taboola.com popin.cc ' +
        'logly.co.jp yads.c.yimg.jp glossom.co.jp maist.jp zucks.net ad-stir.com fourm.jp ' +
        'any-manager.io anymanager.io'
    ).replace(/\./g, '\\.').split(' ').join('|') + ')$', 'i');

    /* new URL() を使わず、ホスト部だけ正規表現で取り出す（相対URLは対象外） */
    function blocked(u) {
        var m = /^(?:https?:)?\/\/([^\/?#:@]*)/i.exec(String(u || '').trim());
        return !!m && RE.test(m[1]);
    }

    var MEDIA = { SCRIPT: 1, IFRAME: 1, IMG: 1 };

    function kill(el) {
        el.removeAttribute('src');
        if (el.tagName === 'SCRIPT') el.type = 'javascript/blocked';
    }

    function clean(el) {
        if (el && el.nodeType === 1 && MEDIA[el.tagName] && blocked(el.getAttribute('src'))) kill(el);
    }

    if (window.fetch && window.Response) {
        var _fetch = window.fetch;
        window.fetch = function (input) {
            return blocked(input && input.url || input)
                ? Promise.resolve(new Response('', { status: 204 }))
                : _fetch.apply(this, arguments);
        };
    }

    if (navigator.sendBeacon) {
        var _beacon = navigator.sendBeacon;
        navigator.sendBeacon = function (url) {
            return blocked(url) || _beacon.apply(this, arguments);
        };
    }

    var xhr = window.XMLHttpRequest && XMLHttpRequest.prototype;
    if (xhr) {
        var _open = xhr.open, _send = xhr.send;
        xhr.open = function (m, url) {
            this._mb = blocked(url);
            return _open.apply(this, arguments);
        };
        xhr.send = function () {
            if (!this._mb) return _send.apply(this, arguments);
        };
    }

    [window.HTMLScriptElement, window.HTMLIFrameElement, window.HTMLImageElement].forEach(function (C) {
        try {
            var d = Object.getOwnPropertyDescriptor(C.prototype, 'src');
            if (!d || !d.configurable || !d.set) return;
            Object.defineProperty(C.prototype, 'src', {
                configurable: true,
                enumerable: d.enumerable,
                get: d.get,
                set: function (v) {
                    if (blocked(v)) kill(this);
                    else d.set.call(this, v);
                }
            });
        } catch (e) {}
    });

    var _attr = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (n, v) {
        if (/^src$/i.test(n) && MEDIA[this.tagName] && blocked(v)) return kill(this);
        return _attr.apply(this, arguments);
    };

    ['appendChild', 'insertBefore', 'replaceChild'].forEach(function (k) {
        var o = Node.prototype[k];
        Node.prototype[k] = function (n) {
            clean(n);
            return o.apply(this, arguments);
        };
    });

    /* ===== 1. 広告CSSフィルター ===== */

    var sel = [
        '[class*="adsbygoogle"]', '[id^="google_ads"]', '[id*="div-gpt-ad"]',
        '[data-ad-slot]', '[data-ad-client]',
        'iframe[src*="googlesyndication"]', 'iframe[src*="doubleclick.net"]', 'iframe[src*="adservice.google"]',
        '[id*="ad_container"]', '[class~="advertisement"]', '[class~="ad-banner"]', '[class~="ad_banner"]',
        '[class~="sticky-ad"]', '[class~="floating-ad"]', '[class~="overlay-ad"]',
        '[class~="interstitial-ad"]', '[class~="fullscreen-ad"]', '[class*="sponsored-ad"]',
        '[data-sponsored="true"]', '.pr-banner', '.pr_banner', '.ad-box'
    ];

    if (gw) {
        sel.push(
            '[class*="c-rectangle-ad-placeholder"]', '[class*="c-rectangle-ad-wrap"]',
            '[class*="c-sp-leaderboard-ad"]', '[class*="ad-overlay"]', '.gdb-cta-banner-outer',
            '[class~="floating-banner"]', '.gtm-ga4-gdb-imp-event', 'a.gdb-ad-footer-creative'
        );
    } else {
        sel.push(
            '[id*="ad-container"]', '[class*="ad-container"]', '[class*="ad_container"]',
            '[class*="ad-wrapper"]', '[class*="ad_wrapper"]', '[class*="ad-slot"]', '[class*="ad_slot"]',
            '[class*="ad-area"]', '[class*="ad_area"]', '[class*="ad-block"]', '[class*="ad_block"]',
            '[class*="infeed-ad"]', '[class*="in-feed-ad"]', '[class*="ogy-ad"]', '[id*="ogy-ad"]',
            '[class~="ad-sticky"]', '[class~="ad-floating"]', '[class~="ad-bottom"]', '[class~="bottom-ad"]',
            '[class~="fixed-ad"]', '[class~="footer-ad"]', '[class~="ad-space"]', '[class~="ad-placeholder"]',
            '[id*="ad-slot"]', '[id*="ad-space"]', '[id*="ad-placeholder"]'
        );
    }

    var ALL = sel.join(',');
    /* data-mac = スクリプトが非表示にした広告跡地 */
    var HID = ALL + ',[data-mac],script,style,noscript';

    function installStyle(root) {
        var s = document.createElement('style');
        s.textContent = ALL + ',[data-mac]{display:none!important}' +
            /* GameWith下部オーバーレイ広告：子要素に追従して親ごと非表示 */
            (gw ? '.to-btn-area:has(.overlay-creative-ad.js-overlay-creative-ad){display:none!important}' : '');
        root.appendChild(s);
    }

    /* ===== 2. 広告跡地の整理 ===== */

    var SAFE = /(^|[\s_-])(main|article|content|entry|post|header|footer|nav|navigation|menu|sidebar|comments?)([\s_-]|$)/i;
    var AD = /(^|[\s_-])(ad[-_]?(slot|space|container|banner|box|unit|area|block|wrapper|bottom|sticky|floating|footer)|ads[-_]?box|advert|advertisement|sponsored|infeed|in-feed)([\s_-]|$)/i;
    var KEEP = 'img,video,audio,picture,canvas,svg,iframe,input,button,select,textarea,table,h1,h2,h3,h4,ul,ol,form,article,main,nav,a[href]';
    var STOP = { BODY: 1, HTML: 1, MAIN: 1, ARTICLE: 1 };

    function nm(e) {
        return (e.id || '') + ' ' + (typeof e.className === 'string' ? e.className : '');
    }

    function hide(el) {
        el.setAttribute('data-mac', '');
    }

    /* 非表示要素を除き、テキストも実体のある要素も無ければ「跡地」 */
    function empty(el) {
        var c = el.childNodes;
        for (var i = 0; i < c.length; i++) {
            var n = c[i];
            if (n.nodeType === 3) {
                if (n.data.trim()) return false;
            } else if (n.nodeType === 1 && !n.matches(HID) && (n.matches(KEEP) || !empty(n))) {
                return false;
            }
        }
        return true;
    }

    function collapse(ad) {
        for (var p = ad.parentElement, i = 0; i < 5 && p; i++, p = p.parentElement) {
            if (p.hasAttribute('data-mac')) continue;
            if (STOP[p.tagName]) break;
            var n = nm(p), a = AD.test(n);
            if (SAFE.test(n) && !a) break;
            if (a || (p.childElementCount < 4 && empty(p))) hide(p);
        }
    }

    /* ===== 3. 下部固定広告（左上に閉じるボタンを持つ固定帯） ===== */

    var CLOSE_TEXT = /^(×|✕|✖|x|close|閉じる)$/i;
    var CLOSE_HINT = /(close|dismiss|batsu|batu)/i;
    var CLOSE_SEL = '[aria-label*="close" i],[title*="close" i],[class*="close" i],[class*="dismiss" i],button,[role="button"]';

    function isClose(el, vw) {
        if (el.hasAttribute('data-mac')) return false;
        var t = el.childElementCount < 3 ? el.textContent.trim() : '';
        if (!(t && t.length < 5 && CLOSE_TEXT.test(t)) &&
            !CLOSE_HINT.test(nm(el) + ' ' + (el.getAttribute('aria-label') || el.title || el.getAttribute('alt') || ''))) return false;
        var r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.width <= 80 && r.height <= 80 && r.left <= vw * 0.4;
    }

    function overlay(btn, vw, vh) {
        for (var p = btn.parentElement, d = 0; d < 6 && p; d++, p = p.parentElement) {
            if (p.hasAttribute('data-mac') || STOP[p.tagName]) break;
            var n = nm(p);
            if (SAFE.test(n) && !AD.test(n)) break;
            var r = p.getBoundingClientRect();
            if (r.bottom >= vh - 24 && r.top >= vh * 0.5 && r.height > 24 && r.height <= 240 && r.width >= vw * 0.5) {
                var pos = getComputedStyle(p).position;
                if (pos === 'fixed' || pos === 'sticky') {
                    hide(p);
                    break;
                }
            }
        }
    }

    /* ===== 4. 追加DOMのバッチ処理 ===== */

    function each(node, s, fn) {
        if (node.matches && node.matches(s)) fn(node);
        if (node.querySelectorAll) Array.prototype.forEach.call(node.querySelectorAll(s), fn);
    }

    function process(node) {
        var vw = innerWidth, vh = innerHeight;
        each(node, ALL, collapse);
        if (vw && vh) each(node, CLOSE_SEL, function (b) {
            if (isClose(b, vw)) overlay(b, vw, vh);
        });
        each(node, 'script[src],iframe[src]', clean);
    }

    var queue = [], full = 0, timer = 0, SKIP = { STYLE: 1, LINK: 1, META: 1, BR: 1 };

    /* アイドル時に実行（未対応ブラウザは200ms後） */
    function idle(f) {
        if (window.requestIdleCallback) requestIdleCallback(f, { timeout: 500 });
        else setTimeout(f, 200);
    }

    function schedule() {
        if (timer) return;
        idle(function () {
            timer = 0;
            var q = queue;
            queue = [];
            if (full) {
                full = 0;
                process(document);
                return;
            }
            for (var i = 0; i < q.length; i++) if (q[i].isConnected) process(q[i]);
        });
        timer = 1;
    }

    function start() {
        installStyle(document.documentElement);

        new MutationObserver(function (ms) {
            for (var i = 0; i < ms.length; i++) {
                var a = ms[i].addedNodes;
                for (var j = 0; j < a.length; j++) {
                    var n = a[j];
                    if (n.nodeType !== 1 || SKIP[n.tagName]) continue;
                    /* 既にキュー内の要素の子孫なら不要。大量追加は捨てる（CSSで非表示済み＋load後に全体走査） */
                    if (queue.length < 40 && !queue.some(function (q) { return q.contains(n); })) queue.push(n);
                }
            }
            if (queue.length) schedule();
        }).observe(document.documentElement, { childList: true, subtree: true });

        /* 読み込み完了後に一度だけ全体走査 */
        addEventListener('load', function () {
            full = 1;
            schedule();
        }, { once: true });
    }

    if (document.documentElement) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });

})();
