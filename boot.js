/* হিসাব সাথী — শুরু: লগইন, সার্ভার-যাচাই, এনক্রিপ্টেড অফলাইন ক্যাশ, নিজে-নিজে হালনাগাদ */
(function () {
  'use strict';
  var CFG = window.HS_CONFIG || {};
  var $ = function (i) { return document.getElementById(i); };
  var enc = new TextEncoder(), dec = new TextDecoder();
  var HS = window.HS = { role: null, ts: null, online: true, dirty: false, X: null, hash: '' };
  var sess = null; // {role,pin,salt,key}
  var bn = function (s) { return String(s); };

  /* ---------- IndexedDB ---------- */
  function idb() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open('hisab-sathi', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('kv'); };
      r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); };
    });
  }
  function kvGet(k) { return idb().then(function (db) { return new Promise(function (res, rej) { var q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = function () { res(q.result); }; q.onerror = function () { rej(q.error); }; }); }); }
  function kvSet(k, v) { return idb().then(function (db) { return new Promise(function (res, rej) { var t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = function () { res(); }; t.onerror = function () { rej(t.error); }; }); }); }

  /* ---------- এনক্রিপশন (PIN থেকে চাবি) ---------- */
  var hasCrypto = !!(window.crypto && crypto.subtle && window.indexedDB);
  function deriveKey(pin, salt) {
    return crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']).then(function (km) {
      return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: salt, iterations: 120000, hash: 'SHA-256' }, km, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    });
  }
  function seal(key, salt, obj) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, enc.encode(JSON.stringify(obj))).then(function (ct) { return { salt: salt, iv: iv, ct: ct }; });
  }
  function unseal(pin, rec) {
    return deriveKey(pin, rec.salt).then(function (key) {
      return crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, key, rec.ct).then(function (pt) { return { obj: JSON.parse(dec.decode(pt)), key: key }; });
    });
  }
  function saveCache(role, ts, data) {
    if (!hasCrypto || !sess || !sess.key) return Promise.resolve();
    return seal(sess.key, sess.salt, { ts: ts, data: data }).then(function (rec) { return kvSet('data_' + role, rec); }).catch(function () {});
  }

  /* ---------- সার্ভার ---------- */
  function api(body, timeout) {
    var ctrl = new AbortController(), t = setTimeout(function () { ctrl.abort(); }, timeout || 30000);
    return fetch(CFG.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), signal: ctrl.signal, redirect: 'follow' })
      .then(function (r) { return r.json(); }).then(function (j) { clearTimeout(t); return j; }, function (e) { clearTimeout(t); throw e; });
  }
  HS.api = function (action, extra) {
    var b = Object.assign({ action: action, role: sess.role, pin: sess.pin }, extra || {});
    return api(b).then(function (j) { if (!j.ok) throw new Error(j.error || 'error'); return j; });
  };
  function hashOf(s) { var h = 5381; for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return h + ':' + s.length; }

  /* ---------- সময় ও অবস্থা ---------- */
  var when = function (t) { return new Date(t).toLocaleString('bn-BD', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).replace(/[০-৯]/g, function (d) { return '০১২৩৪৫৬৭৮৯'.indexOf(d); }); };
  HS.statusText = function () { return (HS.ts ? 'সর্বশেষ আপডেট: ' + when(HS.ts) : 'এখনো আপডেট হয়নি') + ' · ' + (HS.online ? 'অনলাইন' : 'অফলাইন (সংরক্ষিত তথ্য)'); };
  HS.canInstall = function () { return !!HS._ip; };
  HS.install = function () { if (!HS._ip) return; HS._ip.prompt(); HS._ip = null; };
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); HS._ip = e; });
  HS.logout = function () { try { sessionStorage.removeItem('hs_sess'); } catch (e) {} location.reload(); };

  /* ---------- হালনাগাদ ---------- */
  HS.refresh = function (manual) {
    if (!sess || !CFG.API_URL) return Promise.resolve(false);
    return api({ action: 'data', role: sess.role, pin: sess.pin }, 40000).then(function (j) {
      HS.online = true;
      if (!j.ok) { if (j.error === 'bad_pin') HS.logout(); return false; }
      var d = j.data, h = hashOf(JSON.stringify(d));
      HS.ts = Date.now();
      var changed = h !== HS.hash;
      var p = saveCache(sess.role, HS.ts, d);
      if (changed) { HS.dirty = true; HS.hash = h; HS.newData = d; return p.then(function () { if (HS.onUpdate) HS.onUpdate(d, manual); if (HS.onSync) HS.onSync(true, manual); return true; }); }
      if (HS.onSync) HS.onSync(false, manual);
      return false;
    }, function () { HS.online = false; if (HS.onSync) HS.onSync(false, manual); return false; });
  };
  function startAuto() {
    var every = (CFG.REFRESH_SECONDS || 0) * 1000;
    // REFRESH_SECONDS = 0 (ডিফল্ট): নিজে-নিজে হালনাগাদ বন্ধ, শুধু "এখনই হালনাগাদ করুন" চাপলে হবে।
    window.addEventListener('offline', function () { HS.online = false; if (HS.onSync) HS.onSync(false); });
    if (!every) return;
    setInterval(function () { if (!document.hidden && navigator.onLine !== false) HS.refresh(); }, every);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      if (HS.dirty && !HS.holdReload) { location.reload(); return; }
      HS.refresh();
    });
    window.addEventListener('online', function () { HS.refresh(); });
    window.addEventListener('offline', function () { HS.online = false; if (HS.onSync) HS.onSync(false); });
  }

  /* ---------- লগইন ---------- */
  function applyBrand() {
    document.title = CFG.APP_NAME || 'হিসাব সাথী';
    var n = $('appn'); if (n) n.textContent = CFG.APP_NAME;
  }
  function launch(role, data, ts, fresh) {
    HS.role = role; HS.ts = ts; HS.X = data; HS.hash = hashOf(JSON.stringify(data));
    window.__X = data; window.__ROLE = role; HS.fresh = fresh;
    var l = $('login'); if (l) l.remove();
    var s = document.createElement('script'); s.src = 'app.js?v=' + (CFG.V || '1'); document.body.appendChild(s);
    startAuto();
  }
  function tryLogin(role, pin, silent) {
    var msg = function (t, bad) { var e = $('lh'); if (e) { e.textContent = t; e.style.color = bad ? 'var(--ex)' : ''; } };
    if (!CFG.API_URL) { msg('API_URL সেট করা হয়নি (config.js দেখুন)', true); return Promise.resolve(false); }
    msg('যাচাই হচ্ছে…');
    var offlinePath = function () {
      if (!hasCrypto) { msg('ইন্টারনেট সংযোগ পাওয়া যায়নি', true); return false; }
      return kvGet('data_' + role).then(function (rec) {
        if (!rec) { msg('প্রথমবার ইন্টারনেট লাগবে', true); return false; }
        return unseal(pin, rec).then(function (u) {
          sess = { role: role, pin: pin, salt: rec.salt, key: u.key }; HS.online = false;
          launch(role, u.obj.data, u.obj.ts, true); return true;
        }, function () { msg('PIN ঠিক নয়, আবার চেষ্টা করুন।', true); return false; });
      });
    };
    return api({ action: 'data', role: role, pin: pin }, 35000).then(function (j) {
      if (!j.ok) {
        var m = { bad_pin: 'PIN ঠিক নয়, আবার চেষ্টা করুন।', locked: 'অনেকবার ভুল হয়েছে। ১০ মিনিট পরে চেষ্টা করুন।', pins_not_set: 'মালিক এখনো PIN সেট করেননি।', server: 'সার্ভারে সমস্যা: ' + (j.message || '') };
        msg(m[j.error] || 'সংযোগে সমস্যা', true); if (j.error === 'bad_pin' && silent) { try { sessionStorage.removeItem('hs_sess'); } catch (e) {} }
        return false;
      }
      var salt = hasCrypto ? crypto.getRandomValues(new Uint8Array(16)) : null;
      var go = function (key) {
        sess = { role: role, pin: pin, salt: salt, key: key }; HS.online = true;
        try { sessionStorage.setItem('hs_sess', JSON.stringify({ role: role, pin: pin })); } catch (e) {}
        var ts = Date.now(); saveCache(role, ts, j.data); launch(role, j.data, ts, !silent); return true;
      };
      return hasCrypto ? deriveKey(pin, salt).then(go) : go(null);
    }, function () { return offlinePath(); });
  }

  function showLogin(auto) {
    var r = 'family', pv = '';
    var el = $('login') || document.createElement('div'); el.id = 'login'; if (!el.parentNode) document.body.appendChild(el);
    var D = '0123456789';
    el.innerHTML = '<div class="lg"><img class="logo" alt="অ্যাপের আইকন" src="icon-192.png"><h1>' + CFG.APP_NAME + '</h1><div class="sub" style="margin:2px 0 12px">' + (CFG.SUBTITLE || '') + '</div>'
      + '<div class="seg" style="grid-template-columns:1fr 1fr"><button data-role="family" class="on">পরিবার</button><button data-role="owner">মালিক</button></div>'
      + '<div class="dots" id="dots">' + '<i></i>'.repeat(6) + '</div><div class="kp">'
      + [1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (n) { return '<button data-k="' + n + '">' + D[n] + '</button>'; }).join('')
      + '<button class="e"></button><button data-k="0">0</button><button data-k="x" aria-label="মুছুন">⌫</button></div>'
      + '<div class="sub" id="lh" style="margin-top:6px;min-height:20px">কে প্রবেশ করছেন বেছে PIN দিন।</div></div>';
    var paint = function () { [].forEach.call(el.querySelectorAll('#dots i'), function (d, i) { d.classList.toggle('f', i < pv.length); }); };
    var busy = false;
    var go = function () {
      if (busy) return; busy = true;
      tryLogin(r, pv).then(function (ok) {
        busy = false;
        if (!ok) { var dd = $('dots'); if (dd) { dd.classList.add('shake'); setTimeout(function () { dd.classList.remove('shake'); }, 400); } pv = ''; paint(); }
      });
    };
    var key = function (k) { if (busy) return; if (k === 'x') pv = pv.slice(0, -1); else if (pv.length < 6) pv += k; paint(); var e = $('lh'); if (e) e.style.color = ''; if (pv.length === 6) setTimeout(go, 180); };
    [].forEach.call(el.querySelectorAll('[data-role]'), function (b) { b.onclick = function () { r = b.dataset.role; [].forEach.call(el.querySelectorAll('[data-role]'), function (x) { x.classList.toggle('on', x === b); }); pv = ''; paint(); }; });
    [].forEach.call(el.querySelectorAll('[data-k]'), function (b) { b.onclick = function () { key(b.dataset.k); }; });
    document.addEventListener('keydown', function (e) { if (!$('login') || busy) return; if (/^[0-9]$/.test(e.key)) key(e.key); else if (e.key === 'Backspace') key('x'); });
  }

  function start() {
    applyBrand();
    if ('serviceWorker' in navigator) { navigator.serviceWorker.register('sw.js').catch(function () {}); }
    var s = null; try { s = JSON.parse(sessionStorage.getItem('hs_sess')); } catch (e) {}
    if (s && s.role && s.pin) { showLogin(); $('lh').textContent = 'খুলছে…'; tryLogin(s.role, s.pin, true).then(function (ok) { if (!ok) { try { sessionStorage.removeItem('hs_sess'); } catch (e) {} } }); }
    else showLogin();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
