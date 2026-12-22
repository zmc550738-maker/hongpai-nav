/* 紅牌重機導航：離線開啟（14.99）
   原則：
   1. 有網路一律先抓網路上的最新版，存檔只在沒網路（或 5 秒沒回應）時用，
      所以不會卡在舊版。
   2. 整套檔案都下載成功、而且 index.html 版號正確，才算一份完整存檔；
      完整之後才刪掉上一份。
   3. version.json、sw.js、其他網站的請求（地圖、路線、天氣）完全不碰。
   4. 只存程式檔，不存任何個人資料、金鑰或路線。 */
"use strict";
var PREFIX = "hongpai-app-";
var DONE = "__complete";
var WAIT_MS = 5000;
var FILES = ["manifest.json", "icon-192.png", "apple-touch-icon.png",
  "vendor/leaflet.css", "vendor/leaflet.js",
  "vendor/maplibre-gl.css", "vendor/maplibre-gl.js",
  "vendor/leaflet-maplibre-gl.js"];
function abs(p) { return new URL(p, self.registration.scope).href; }

self.addEventListener("install", function () { self.skipWaiting(); });
self.addEventListener("activate", function (e) {
  e.waitUntil(self.clients.claim());
});

/* 目前可用的完整存檔（正常只有一份；多份時取最新完成的） */
function currentCache() {
  return caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) {
      return k.indexOf(PREFIX) === 0;
    }).map(function (k) {
      return caches.open(k).then(function (c) {
        return c.match(abs(DONE)).then(function (r) {
          return r ? r.text().then(function (t) {
            return { cache: c, at: Number(t) || 0 };
          }) : null;
        });
      });
    }));
  }).then(function (list) {
    var best = null;
    list.forEach(function (x) { if (x && (!best || x.at > best.at)) best = x; });
    return best ? best.cache : null;
  });
}

function get(url) {
  return fetch(url, { cache: "no-cache" }).then(function (r) {
    if (!r.ok) throw new Error(url + " HTTP " + r.status);
    return r;
  });
}
var saving = null;
function saveVersion(v) {
  if (saving) return saving;
  var name = PREFIX + v;
  saving = caches.open(name).then(function (c) {
    return c.match(abs(DONE)).then(function (done) {
      if (done) return true;
      return get(abs("index.html")).then(function (r) {
        return r.text().then(function (html) {
          /* 伺服器上已經是別的版本：這次不存，等 App 更新後再存 */
          if (html.indexOf('__APP_VERSION = "' + v + '"') === -1 ||
              html.indexOf("</html>") === -1) {
            throw new Error("版本不符");
          }
          return c.put(abs("index.html"), new Response(html, {
            headers: { "Content-Type": "text/html; charset=utf-8" } }));
        });
      }).then(function () {
        var urls = FILES.map(abs).concat(
          abs("lkroute.js?v=" + encodeURIComponent(v)));
        return Promise.all(urls.map(function (u) {
          return get(u).then(function (r) { return c.put(u, r); });
        }));
      }).then(function () {
        return c.put(abs(DONE), new Response(String(Date.now())));
      }).then(function () { return true; });
    });
  }).then(function () {
    return caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) {
        return k.indexOf(PREFIX) === 0 && k !== name;
      }).map(function (k) { return caches.delete(k); }));
    });
  }).then(function () { return true; });
  var clear = function () { saving = null; };
  saving.then(clear, clear);
  return saving;
}
self.addEventListener("message", function (e) {
  var d = e.data || {};
  if (d.type !== "save-version" || !/^[\w.\-]{1,40}$/.test(d.v || "")) return;
  var port = e.ports && e.ports[0];
  e.waitUntil(saveVersion(d.v).then(function () {
    if (port) port.postMessage({ ok: true });
  }, function (err) {
    if (port) port.postMessage({ ok: false, error: String(err && err.message || err) });
  }));
});

/* 先網路；失敗、伺服器錯誤或太久沒回應才用存檔 */
function networkFirst(req, saved) {
  if (!saved) return fetch(req);
  return new Promise(function (resolve) {
    var done = false;
    function use(r) { if (!done) { done = true; clearTimeout(t); resolve(r); } }
    var t = setTimeout(function () { use(saved); }, WAIT_MS);
    fetch(req).then(function (r) {
      use(r.status >= 400 ? saved : r);
    }, function () { use(saved); });
  });
}
self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url), scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin ||
      url.pathname.indexOf(scope.pathname) !== 0) return;
  var rel = url.pathname.slice(scope.pathname.length);
  var page = rel === "" || rel === "index.html" || rel === "beta.html";
  if (!page && rel !== "lkroute.js" && FILES.indexOf(rel) === -1) return;
  e.respondWith(currentCache().catch(function () { return null; })
    .then(function (c) {
      if (!c) return fetch(req);
      if (page) {
        return c.match(abs("index.html")).then(function (r) {
          return networkFirst(req, r);
        });
      }
      if (rel === "lkroute.js") {
        /* 網址帶版號，跟 index.html 是同一套；版號相同直接用存檔 */
        return c.match(url.href).then(function (r) { return r || fetch(req); });
      }
      return c.match(abs(rel)).then(function (r) { return networkFirst(req, r); });
    }));
});
