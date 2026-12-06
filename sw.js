/* sw.js — service worker: تثبيت التطبيق (PWA) + **كاش هيكل البرنامج** عشان البرنامج يفتح بدون إنترنت.
 *
 * بناء 408 — سبب التغيير (بلاغ المالك 06/12): «البرنامج مش بيفتح من غير نت».
 * النسخ السابقة كانت بتعمل network-only لكل حاجة (ما عدا vendor/)، وبتفضّي كل الكاشات
 * عند التفعيل. النتيجة: على جهاز مقطوع عنه النت مفيش نسخة من index.html/app.js/data.js
 * تفتح، فالبرنامج ما بيقومش خالص. الاختبار القديم كان بيحمّل الصفحة من الشبكة في iframe،
 * فما اختبرش الوصول للصفحة نفسها بدون نت.
 *
 * اللي بيتغيّر:
 *  - كاش «هيكل» واحد مربوط برقم البناء (SHELL_CACHE = mizan-shell-v<BUILD>).
 *    نفس البناء = نفس الكاش = مفيش خلط بين app.js قديم و index.html جديد.
 *    البناء الجديد = كاش جديد باسم جديد، والقديم يتمسح عند التفعيل.
 *  - التنقل (navigation) وملفات الهيكل: **الشبكة الأول** بمهلة قصيرة، ولو النت واقع
 *    نرجع للكاش. ولو الشبكة ردّت ببناء مختلف عن بناء هذا الـSW، ما نكتبهوش في الكاش.
 *  - باقي الطلبات (كل نداءات بيانات المستخدم للسحابة): network-only، صفر كاش.
 *    مفيش أي بيانات مستخدم بتتخزن على الجهاز من هنا.
 */
"use strict";

const SW_VERSION = "96";
const SHELL_CACHE = "mizan-shell-v" + SW_VERSION;
const VENDOR_CACHE = "mizan-vendor-v" + SW_VERSION;
const NET_TIMEOUT_MS = 4000;

/* ملفات الهيكل الثابتة — نفس اللي index.html بيطلبها بنفس ترتيب ?v=.
   manifest.webmanifest من غير ?v= (زي ما هو في index.html). */
const SHELL_FILES = [
  { path: "styles.css", v: true },
  { path: "manifest.webmanifest", v: false },
  { path: "lib_supabase.js", v: true },
  { path: "supabase.config.js", v: true },
  { path: "data.js", v: true },
  { path: "cloud.js", v: true },
  { path: "install.js", v: true },
  { path: "excel_import.js", v: true },
  { path: "pharma.js", v: true },
  { path: "vendor/exceljs.min.js", v: true },
  { path: "vendor/jspdf.umd.min.js", v: true },
  { path: "vendor/html2canvas.min.js", v: true },
  { path: "app.js", v: true },
  { path: "updates-publish.js", v: true },
  { path: "theme.js", v: true },
  { path: "icons/pharma-icon-180.png", v: false },
  { path: "icons/pharma-icon-192.png", v: false }
];

function shellUrl(f) {
  return f.v ? (f.path + "?v=" + SW_VERSION) : f.path;
}

/* البرنامج بينشر على مسارين: جذر النطاق (ميزان) و /mizan-pharma-site/ (فارما).
   فالمطابقة بتحصل بآخر جزء من المسار، والكاش بيتخزن بمفتاح نسبي للـSW نفسه. */
function shellFileFor(pathname) {
  const p = String(pathname || "").replace(/^\//, "");
  for (let i = 0; i < SHELL_FILES.length; i++) {
    const f = SHELL_FILES[i];
    if (p === f.path || p.slice(-(f.path.length + 1)) === "/" + f.path) return f;
  }
  return null;
}

/* التحميل المسبق: كل ملف لوحده، وفشل ملف ما يفشّلش التثبيت كله. */
async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  const jobs = [{ url: "index.html", key: "index.html" }].concat(
    SHELL_FILES.map(function (f) { return { url: shellUrl(f), key: shellUrl(f) }; })
  );
  await Promise.all(jobs.map(async function (j) {
    try {
      const res = await fetch(new Request(j.url, { cache: "reload" }));
      if (!res || !res.ok) return;
      if (j.url.indexOf("vendor/") === 0) {
        const vc = await caches.open(VENDOR_CACHE);
        await vc.put(j.key, res.clone());
      } else {
        await cache.put(j.key, res.clone());
      }
    } catch (e) { /* تجاهل: ملف واحد مش موجود ما يوقفش التثبيت */ }
  }));
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(precacheShell().catch(function () { }));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.map(function (k) {
          if (k === SHELL_CACHE || k === VENDOR_CACHE) return null;
          return caches.delete(k);
        }));
      } catch (e) { /* تجاهل */ }
      await self.clients.claim();
      /* 📲 بناء 297: الإشارة للنوافذ الحيّة — الـPWA المفتوح من الهوم اسكرين ممكن
         يقعد أيام بكود قديم بلا ريلود. الصفحة هي اللي بتقرر: مافيش فاتورة منفتحة
         ⇒ ريلود شفاف؛ فيه شغل ⇒ توست ودّي. الإشارة مجرد اقتراح، صفر إجبار وسط شغل. */
      try {
        const cs = await self.clients.matchAll({ includeUncontrolled: true, type: "window" });
        cs.forEach((c) => { try { c.postMessage({ type: "MIZAN_SW_UPDATED", version: SW_VERSION }); } catch (e) { } });
      } catch (e) { /* تجاهل */ }
    })()
  );
});

/* الشبكة الأول بمهلة قصيرة، وبعدين الكاش. */
async function networkFirst(request, cacheKey, ignoreSearch) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(cacheKey, ignoreSearch ? { ignoreSearch: true } : undefined);
  let timer = null;
  try {
    const netP = fetch(request);
    const timeoutP = new Promise(function (_, reject) {
      timer = setTimeout(function () { reject(new Error("net timeout")); }, NET_TIMEOUT_MS);
    });
    const res = await Promise.race([netP, timeoutP]);
    if (res && res.ok) {
      /* ما نكتبش في الكاش إلا لو الرد بتاع نفس بناء هذا الـSW (منع خلط بناءين). */
      try {
        const html = await res.clone().text();
        if (html.indexOf("MIZAN_BUILD = " + SW_VERSION) >= 0) {
          await cache.put(cacheKey, new Response(html, {
            status: res.status,
            statusText: res.statusText,
            headers: res.headers
          }));
        }
      } catch (e) { /* لو القراءة فشلت نرجّع الرد زي ما هو */ }
      return res;
    }
    return cached || res;
  } catch (e) {
    if (cached) return cached;
    try { return await fetch(request); } catch (e2) { return Response.error(); }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let u;
  try { u = new URL(req.url); } catch (e) { return; }
  if (u.origin !== self.location.origin) return; // نداءات السحابة برّه الأصل: زي ما هي

  /* 📲 بناء 292: مكتبات الـPDF الثابتة (vendor/ — جافاسكربت رخص MIT، ليست بيانات مستخدم)
     كاش-أول، عشان إقلاع أوفلاين ما يسّبش «ملفات PDF مش محمّلة». */
  if (u.pathname.indexOf("/vendor/") >= 0) {
    event.respondWith((async () => {
      try {
        const c = await caches.open(VENDOR_CACHE);
        const hit = await c.match(u.pathname);
        if (hit) return hit;
        const r = await fetch(req);
        if (r && r.ok) { try { await c.put(u.pathname, r.clone()); } catch (e) { } }
        return r;
      } catch (e) {
        try { return await fetch(req); } catch (e2) { return Response.error(); }
      }
    })());
    return;
  }

  /* فتح البرنامج (تنقّل): الشبكة الأول، والكاش لو النت واقع — ده اللي بيخلي البرنامج يفتح أوفلاين. */
  if (req.mode === "navigate") {
    event.respondWith(networkFirst(req, "index.html", true));
    return;
  }

  /* ملفات الهيكل: من الكاش (نفس البناء) وإلا الشبكة. */
  const sf = shellFileFor(u.pathname);
  if (sf) {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const hit = await cache.match(sf.path, { ignoreSearch: true });
      if (hit) return hit;
      try { return await fetch(req); } catch (e) { return Response.error(); }
    })());
    return;
  }

  /* الباقي (منها كل قراءات/كتابات البيانات): network-only، صفر كاش. */
  event.respondWith(fetch(req));
});
