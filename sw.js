/* হিসাব সাথী — সার্ভিস ওয়ার্কার: অ্যাপের ফাইল অফলাইনে চালু রাখে। আর্থিক ডেটা এখানে রাখা হয় না (সেটা আলাদা এনক্রিপ্টেড ক্যাশে)। */
const V = 'hs-v4';
const SHELL = ['./', 'index.html', 'style.css', 'boot.js', 'app.js', 'config.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'avatar.jpg',
  'hs-400.woff2', 'hs-700.woff2', 'in-400.woff2', 'in-700.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // API অনুরোধ কখনো ক্যাশ হয় না
  const code = /\.(js|css|html|webmanifest)$/.test(u.pathname) || u.pathname.endsWith('/');
  if (code) { // কোড: আগে ইন্টারনেট থেকে (সবসময় নতুন সংস্করণ), না পেলে ক্যাশ (অফলাইন)
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) { const c = r.clone(); caches.open(V).then(k => k.put(e.request, c)); } return r; })
      .catch(() => caches.open(V).then(k => k.match(e.request, { ignoreSearch: true }))));
    return;
  }
  e.respondWith(caches.open(V).then(c => c.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }))));
});
