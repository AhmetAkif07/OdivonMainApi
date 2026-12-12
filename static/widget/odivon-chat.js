/*!
 * Odivon Canl\u0131 Destek widget'\u0131 \u2014 t\u00fcm Odivon \u00fcr\u00fcnlerinin tan\u0131t\u0131m sayfalar\u0131 i\u00e7in ortak.
 *
 * Kullan\u0131m (sayfan\u0131n sonuna, </body> \u00f6ncesine):
 *   <script src="https://mainapi.odivon.com/widget/odivon-chat.js" data-product="gym" async></script>
 *
 * Se\u00e7enekler (script etiketinde):
 *   data-product   \u00dcr\u00fcn kodu (zorunlu): gym, vet, diet, hair, beauty, cyber-ready \u2026
 *   data-title     Ba\u015fl\u0131k (varsay\u0131lan "Odivon Canl\u0131 Destek")
 *   data-greeting  Kar\u015f\u0131lama metni
 *   data-color     Ana renk (varsay\u0131lan #4f46e5)
 *   data-position  right | left (varsay\u0131lan right)
 *   data-api       API k\u00f6k\u00fc (varsay\u0131lan: bu dosyan\u0131n geldi\u011fi alan ad\u0131 + /api/v1)
 *   data-lang      tr | en (varsay\u0131lan tr)
 *   data-site      Birden \u00e7ok \u00fcr\u00fcn\u00fc tan\u0131tan sitelerde ortak g\u00f6r\u00fc\u015fme anahtar\u0131 (\u00f6r. odivon-web):
 *                  ziyaret\u00e7i sayfalar aras\u0131nda gezse de tek g\u00f6r\u00fc\u015fmesi kal\u0131r.
 *
 * Tek sayfa uygulamalar\u0131nda (SPA) sayfa de\u011fi\u015fince:
 *   window.OdivonChat.setProduct('vet');  // yeni ba\u015flayacak g\u00f6r\u00fc\u015fmenin \u00fcr\u00fcn\u00fc
 *   window.OdivonChat.setLang('en');
 *   window.OdivonChat.open();
 *
 * Dosya yaln\u0131zca ASCII i\u00e7erir (T\u00fcrk\u00e7e karakterler \\u ka\u00e7\u0131\u015fl\u0131), b\u00f6ylece sayfan\u0131n karakter kodlamas\u0131 ne olursa olsun do\u011fru g\u00f6r\u00fcn\u00fcr.
 * Mesajlar MainAPI'de (D1) tutulur, panelde Canl\u0131 Destek ekran\u0131nda \u00fcr\u00fcne g\u00f6re gruplan\u0131r.
 * Yeni yan\u0131tlar WebSocket ile gelir; soket kapal\u0131yken pencere a\u00e7\u0131kken seyrek yoklama yap\u0131l\u0131r.
 */
(function () {
  'use strict';
  if (window.__odivonChatLoaded) return;
  window.__odivonChatLoaded = true;

  var script =
    document.currentScript ||
    (function () {
      var all = document.querySelectorAll('script[src*="odivon-chat"]');
      return all[all.length - 1];
    })();
  if (!script) return;

  var product = (script.getAttribute('data-product') || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(product)) {
    if (window.console) console.warn('[odivon-chat] data-product eksik veya ge\u00e7ersiz');
    return;
  }
  var apiBase = (script.getAttribute('data-api') || new URL(script.src, location.href).origin + '/api/v1').replace(/\/+$/, '');
  var TEXTS = {
    tr: {
      title: 'Odivon Canl\u0131 Destek',
      greeting: 'Merhaba! \ud83d\udc4b Sorular\u0131n\u0131z\u0131 yaz\u0131n, ekibimiz buradan yan\u0131tlas\u0131n. \u00c7evrimd\u0131\u015f\u0131ysak e-postan\u0131za d\u00f6neriz.',
      status: 'Genellikle birka\u00e7 dakikada yan\u0131tlar\u0131z',
      closed: 'G\u00f6r\u00fc\u015fme kapand\u0131; yazarsan\u0131z yeniden a\u00e7\u0131l\u0131r',
      close: 'Kapat',
      launcher: 'Canl\u0131 destek',
      contact: 'Size geri d\u00f6nebilmemiz i\u00e7in (iste\u011fe ba\u011fl\u0131):',
      name: 'Ad\u0131n\u0131z',
      email: 'E-posta',
      save: 'Kaydet',
      skip: 'Ge\u00e7',
      placeholder: 'Mesaj\u0131n\u0131z\u0131 yaz\u0131n\u2026',
      message: 'Mesaj',
      send: 'G\u00f6nder',
      agent: 'Odivon',
      expired: 'G\u00f6r\u00fc\u015fme s\u00fcresi doldu, l\u00fctfen mesaj\u0131n\u0131z\u0131 tekrar g\u00f6nderin.',
      tooMany: '\u00c7ok fazla deneme; biraz sonra tekrar deneyin.',
      failed: 'Mesaj g\u00f6nderilemedi, tekrar deneyin.',
      badEmail: 'Ge\u00e7erli bir e-posta yaz\u0131n.',
      saveFailed: 'Kaydedilemedi, tekrar deneyin.',
    },
    en: {
      title: 'Odivon Live Support',
      greeting: 'Hi! \ud83d\udc4b Write your question and our team will answer here. If we are offline, we will reply by email.',
      status: 'We usually reply within a few minutes',
      closed: 'This chat was closed; write to reopen it',
      close: 'Close',
      launcher: 'Live support',
      contact: 'So we can get back to you (optional):',
      name: 'Your name',
      email: 'Email',
      save: 'Save',
      skip: 'Skip',
      placeholder: 'Type your message\u2026',
      message: 'Message',
      send: 'Send',
      agent: 'Odivon',
      expired: 'This chat has expired, please send your message again.',
      tooMany: 'Too many attempts; please try again shortly.',
      failed: 'The message could not be sent, please try again.',
      badEmail: 'Please enter a valid email.',
      saveFailed: 'Could not save, please try again.',
    },
  };
  var lang = script.getAttribute('data-lang') === 'en' ? 'en' : 'tr';
  function T(key) {
    if (key === 'title' && script.getAttribute('data-title')) return script.getAttribute('data-title');
    if (key === 'greeting' && script.getAttribute('data-greeting')) return script.getAttribute('data-greeting');
    return TEXTS[lang][key];
  }
  var color = /^#[0-9a-f]{3,8}$/i.test(script.getAttribute('data-color') || '') ? script.getAttribute('data-color') : '#4f46e5';
  var left = script.getAttribute('data-position') === 'left';
  var siteKey = (script.getAttribute('data-site') || '').trim();
  var STORE_KEY = 'odivon-chat:' + (/^[a-z0-9-]{2,40}$/i.test(siteKey) ? siteKey : product);
  var POLL_MS = 20000;
  var PING_MS = 30000;

  // \u2500\u2500\u2500 Durum \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  var state = { id: null, token: null, messages: [], open: false, unread: 0, closed: false, contactAsked: false };
  try {
    var saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (saved && saved.id && saved.token) {
      state.id = saved.id;
      state.token = saved.token;
      state.contactAsked = !!saved.contactAsked;
    }
  } catch (e) {}

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ id: state.id, token: state.token, contactAsked: state.contactAsked }));
    } catch (e) {}
  }

  function forget() {
    state.id = null;
    state.token = null;
    state.messages = [];
    try {
      localStorage.removeItem(STORE_KEY);
    } catch (e) {}
  }

  function api(method, path, body) {
    var headers = { Accept: 'application/json' };
    if (body) headers['Content-Type'] = 'application/json';
    if (state.token) headers['X-Visitor-Token'] = state.token;
    return fetch(apiBase + '/support/chat/public' + path, {
      method: method,
      headers: headers,
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'omit',
    }).then(function (res) {
      return res
        .json()
        .catch(function () {
          return {};
        })
        .then(function (json) {
          if (!res.ok) {
            var err = new Error((json && json.error && json.error.message) || json.message || '\u0130stek ba\u015far\u0131s\u0131z');
            err.status = res.status;
            throw err;
          }
          return json && typeof json === 'object' && 'success' in json && 'data' in json ? json.data : json;
        });
    });
  }

  // \u2500\u2500\u2500 Aray\u00fcz (Shadow DOM: sayfan\u0131n stillerinden etkilenmez) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  var host = document.createElement('div');
  host.setAttribute('data-odivon-chat', product);
  var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
  var side = left ? 'left' : 'right';
  root.innerHTML =
    '<style>' +
    ':host{all:initial}' +
    '*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}' +
    '.wrap{position:fixed;' + side + ':20px;bottom:20px;z-index:2147483000;display:flex;flex-direction:column;align-items:' + (left ? 'flex-start' : 'flex-end') + ';gap:12px}' +
    '.fab{width:58px;height:58px;border-radius:50%;border:0;cursor:pointer;background:' + color + ';color:#fff;box-shadow:0 10px 30px rgba(15,23,42,.25);display:flex;align-items:center;justify-content:center;position:relative;transition:transform .15s}' +
    '.fab:hover{transform:scale(1.06)}.fab svg{width:28px;height:28px}' +
    '.badge{position:absolute;top:-4px;' + (left ? 'left' : 'right') + ':-4px;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:#e11d48;color:#fff;font-size:11px;font-weight:700;display:none;align-items:center;justify-content:center}' +
    '.panel{width:min(370px,calc(100vw - 40px));height:min(540px,calc(100vh - 110px));background:#fff;border-radius:18px;box-shadow:0 20px 50px rgba(15,23,42,.28);display:none;flex-direction:column;overflow:hidden;border:1px solid #e2e8f0}' +
    '.open .panel{display:flex}' +
    '.head{background:' + color + ';color:#fff;padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:8px}' +
    '.head b{font-size:15px;display:block}.head small{font-size:12px;opacity:.85}' +
    '.x{background:transparent;border:0;color:#fff;cursor:pointer;font-size:22px;line-height:1;padding:4px 6px;border-radius:8px}.x:hover{background:rgba(255,255,255,.15)}' +
    '.body{flex:1;overflow-y:auto;padding:14px;background:#f8fafc;display:flex;flex-direction:column;gap:8px}' +
    '.msg{max-width:82%;padding:9px 12px;border-radius:16px;font-size:14px;line-height:1.4;white-space:pre-wrap;word-wrap:break-word}' +
    '.me{align-self:flex-end;background:' + color + ';color:#fff;border-bottom-right-radius:5px}' +
    '.them{align-self:flex-start;background:#fff;color:#0f172a;border:1px solid #e2e8f0;border-bottom-left-radius:5px}' +
    '.sys{align-self:center;font-size:11px;color:#94a3b8}' +
    '.time{display:block;font-size:10px;opacity:.7;margin-top:3px;text-align:right}' +
    '.contact{padding:10px 12px;border-top:1px solid #e2e8f0;background:#fff;display:none;gap:6px;flex-direction:column}' +
    '.contact.show{display:flex}.contact p{margin:0;font-size:12px;color:#475569}' +
    '.row{display:flex;gap:6px}' +
    'input,textarea{width:100%;border:1px solid #cbd5e1;border-radius:10px;padding:8px 10px;font-size:13px;outline:none;color:#0f172a;background:#fff}' +
    'input:focus,textarea:focus{border-color:' + color + '}' +
    '.foot{padding:10px;border-top:1px solid #e2e8f0;display:flex;gap:8px;align-items:flex-end;background:#fff}' +
    'textarea{resize:none;height:44px;max-height:120px;font-size:14px}' +
    '.send{width:44px;height:44px;flex:none;border:0;border-radius:12px;background:' + color + ';color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center}' +
    '.send:disabled{opacity:.5;cursor:default}.send svg{width:20px;height:20px}' +
    '.small{border:0;background:transparent;color:' + color + ';cursor:pointer;font-size:12px;font-weight:600;padding:4px 0;align-self:flex-start}' +
    '.err{color:#e11d48;font-size:12px;padding:0 12px 8px;display:none}' +
    '.trap{position:absolute;left:-9999px;width:1px;height:1px;opacity:0}' +
    '.brand{font-size:10px;color:#94a3b8;text-align:center;padding:0 0 6px;background:#fff}' +
    '</style>' +
    '<div class="wrap">' +
    '<div class="panel" role="dialog">' +
    '<div class="head"><div><b class="title"></b><small class="status"></small></div><button class="x">\u00d7</button></div>' +
    '<div class="body" aria-live="polite"></div>' +
    '<div class="contact"><p class="ctext"></p><div class="row"><input class="cname" maxlength="80"><input class="cmail" type="email" maxlength="160"></div><div class="row"><button class="small csave"></button><button class="small cskip" style="color:#94a3b8"></button></div></div>' +
    '<div class="err"></div>' +
    '<form class="foot"><input class="trap" name="website" tabindex="-1" autocomplete="off"><textarea maxlength="2000"></textarea>' +
    '<button class="send" type="submit"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"/></svg></button></form>' +
    '<div class="brand">Odivon</div>' +
    '</div>' +
    '<button class="fab"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12c0 4.4-4 8-9 8-1.5 0-3-.3-4.3-.9L3 20l1.4-3.7C3.5 15 3 13.6 3 12c0-4.4 4-8 9-8s9 3.6 9 8z"/></svg><span class="badge"></span></button>' +
    '</div>';

  function $(sel) {
    return root.querySelector(sel);
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function time(iso) {
    try {
      var d = new Date(iso);
      return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    } catch (e) {
      return '';
    }
  }

  var wrap = $('.wrap');
  var body = $('.body');
  var input = $('textarea');
  var sendBtn = $('.send');
  var errBox = $('.err');
  var badge = $('.badge');

  /** Dile ba\u011fl\u0131 sabit metinler (setLang ile de\u011fi\u015fir). */
  function applyTexts() {
    $('.panel').setAttribute('aria-label', T('title'));
    $('.title').textContent = T('title');
    $('.x').setAttribute('aria-label', T('close'));
    $('.ctext').textContent = T('contact');
    $('.cname').setAttribute('placeholder', T('name'));
    $('.cmail').setAttribute('placeholder', T('email'));
    $('.csave').textContent = T('save');
    $('.cskip').textContent = T('skip');
    input.setAttribute('placeholder', T('placeholder'));
    input.setAttribute('aria-label', T('message'));
    sendBtn.setAttribute('aria-label', T('send'));
    $('.fab').setAttribute('aria-label', T('launcher'));
    $('.fab').setAttribute('title', T('title'));
  }

  function render() {
    var html = '<div class="msg them">' + esc(T('greeting')) + '</div>';
    for (var i = 0; i < state.messages.length; i++) {
      var m = state.messages[i];
      if (m.author === 'system') html += '<div class="sys">' + esc(m.body) + '</div>';
      else
        html +=
          '<div class="msg ' + (m.author === 'user' ? 'me' : 'them') + '">' + esc(m.body) +
          '<span class="time">' + (m.author === 'agent' ? T('agent') + ' \u00b7 ' : '') + time(m.createdAt) + '</span></div>';
    }
    body.innerHTML = html;
    body.scrollTop = body.scrollHeight;
    $('.status').textContent = state.closed ? T('closed') : T('status');
    $('.contact').className = 'contact' + (state.id && !state.contactAsked ? ' show' : '');
    badge.textContent = String(state.unread);
    badge.style.display = state.unread && !state.open ? 'flex' : 'none';
  }

  function showError(text) {
    errBox.textContent = text || '';
    errBox.style.display = text ? 'block' : 'none';
  }

  function merge(fresh) {
    var known = {};
    for (var i = 0; i < state.messages.length; i++) known[state.messages[i].id] = true;
    var added = 0;
    for (var j = 0; j < fresh.length; j++) {
      if (known[fresh[j].id]) continue;
      state.messages.push(fresh[j]);
      if (fresh[j].author !== 'user') added++;
      if (fresh[j].author === 'system') state.closed = fresh[j].body.indexOf('kapat\u0131ld\u0131') !== -1;
      if (fresh[j].author === 'user') state.closed = false;
    }
    state.messages.sort(function (a, b) {
      return a.id < b.id ? -1 : 1;
    });
    return added;
  }

  // \u2500\u2500\u2500 Sunucu ile e\u015fitleme \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  function load() {
    if (!state.id) return Promise.resolve();
    return api('GET', '/conversations/' + encodeURIComponent(state.id))
      .then(function (res) {
        state.messages = [];
        merge(res.messages || []);
        state.closed = res.conversation && res.conversation.status === 'closed';
        state.unread = (res.conversation && res.conversation.unreadUser) || 0;
        if (res.conversation && (res.conversation.name || res.conversation.email)) state.contactAsked = true;
        render();
        connect();
      })
      .catch(function (e) {
        if (e.status === 404 || e.status === 401) forget();
        render();
      });
  }

  function refresh() {
    if (!state.id) return;
    var last = state.messages.length ? state.messages[state.messages.length - 1].id : '';
    api('GET', '/conversations/' + encodeURIComponent(state.id) + '/messages' + (last ? '?after=' + encodeURIComponent(last) : ''))
      .then(function (fresh) {
        var added = merge(fresh || []);
        if (added && !state.open) state.unread += added;
        if (added && state.open) markRead(true);
        render();
      })
      .catch(function () {});
  }

  function markRead(force) {
    if (!state.id || (!state.unread && !force)) return;
    state.unread = 0;
    api('POST', '/conversations/' + encodeURIComponent(state.id) + '/read').catch(function () {});
  }

  // \u2500\u2500\u2500 Canl\u0131 kanal \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  var socket = null;
  var pingTimer = null;
  var retryMs = 2000;
  var retryTimer = null;
  var unavailable = false;

  function connect() {
    if (!state.id || socket || retryTimer || unavailable || typeof WebSocket === 'undefined') return;
    api('POST', '/conversations/' + encodeURIComponent(state.id) + '/live-ticket')
      .then(function (t) {
        var origin = new URL(apiBase);
        var ws = new WebSocket((origin.protocol === 'https:' ? 'wss://' : 'ws://') + origin.host + t.path);
        socket = ws;
        ws.onopen = function () {
          retryMs = 2000;
          pingTimer = setInterval(function () {
            if (ws.readyState === 1) ws.send('ping');
          }, PING_MS);
        };
        ws.onmessage = function (ev) {
          if (ev.data === 'pong') return;
          try {
            var msg = JSON.parse(ev.data);
            if (msg.topic && msg.topic.indexOf('support.visitor:') === 0) refresh();
          } catch (e) {}
        };
        ws.onclose = function () {
          if (socket !== ws) return;
          socket = null;
          clearInterval(pingTimer);
          retry();
        };
        ws.onerror = function () {
          ws.close();
        };
      })
      .catch(function (e) {
        if (e.status === 503) unavailable = true;
        else retry();
      });
  }

  function retry() {
    retryTimer = setTimeout(function () {
      retryTimer = null;
      connect();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, 60000);
  }

  // Soket yokken ve pencere a\u00e7\u0131kken yedek yoklama.
  setInterval(function () {
    if (state.open && state.id && !socket && document.visibilityState === 'visible') refresh();
  }, POLL_MS);

  // \u2500\u2500\u2500 Olaylar \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  function toggle(open) {
    state.open = open;
    wrap.className = 'wrap' + (open ? ' open' : '');
    if (open) {
      markRead();
      render();
      setTimeout(function () {
        input.focus();
      }, 50);
    } else render();
  }

  $('.fab').addEventListener('click', function () {
    toggle(!state.open);
  });
  $('.x').addEventListener('click', function () {
    toggle(false);
  });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });
  $('form').addEventListener('submit', function (e) {
    e.preventDefault();
    send();
  });

  var sending = false;
  function send() {
    var text = input.value.trim();
    if (!text || sending) return;
    sending = true;
    sendBtn.disabled = true;
    showError('');
    var request = state.id
      ? api('POST', '/conversations/' + encodeURIComponent(state.id) + '/messages', { body: text }).then(function (m) {
          merge([m]);
        })
      : api('POST', '/conversations', {
          product: product,
          message: text,
          pageUrl: location.href,
          website: $('.trap').value || undefined,
        }).then(function (res) {
          state.id = res.conversation.id;
          state.token = res.token;
          state.messages = [];
          merge(res.messages || []);
          save();
          connect();
        });
    request
      .then(function () {
        input.value = '';
        render();
      })
      .catch(function (e) {
        if (state.id && (e.status === 404 || e.status === 401)) {
          forget();
          showError(T('expired'));
        } else showError(e.status === 429 ? T('tooMany') : T('failed'));
      })
      .then(function () {
        sending = false;
        sendBtn.disabled = false;
      });
  }

  $('.csave').addEventListener('click', function () {
    var name = $('.cname').value.trim();
    var email = $('.cmail').value.trim();
    if (!name && !email) return;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showError(T('badEmail'));
      return;
    }
    showError('');
    api('PATCH', '/conversations/' + encodeURIComponent(state.id) + '/contact', { name: name || undefined, email: email || undefined })
      .then(function () {
        state.contactAsked = true;
        save();
        render();
      })
      .catch(function () {
        showError(T('saveFailed'));
      });
  });
  $('.cskip').addEventListener('click', function () {
    state.contactAsked = true;
    save();
    render();
  });

  // Sayfa taraf\u0131 denetimi (tek sayfa uygulamalar\u0131 i\u00e7in).
  window.OdivonChat = {
    /** Hen\u00fcz ba\u015flamam\u0131\u015f g\u00f6r\u00fc\u015fmenin \u00fcr\u00fcn\u00fc; ba\u015flam\u0131\u015f g\u00f6r\u00fc\u015fme \u00fcr\u00fcn\u00fcn\u00fc korur. */
    setProduct: function (code) {
      code = String(code || '').trim().toLowerCase();
      if (/^[a-z0-9][a-z0-9-]{1,31}$/.test(code)) product = code;
    },
    setLang: function (value) {
      lang = value === 'en' ? 'en' : 'tr';
      applyTexts();
      render();
    },
    open: function () {
      toggle(true);
    },
    close: function () {
      toggle(false);
    },
  };

  function mount() {
    document.body.appendChild(host);
    applyTexts();
    render();
    load();
  }
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);
})();
