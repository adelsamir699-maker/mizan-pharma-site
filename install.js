/* install.js — شاشة الدخول: تنزيل برنامج الويندوز (مثبّت واحد) + تثبيت نسخة المتصفح (PWA).
 *
 * الزرار الأساسي «تنزيل ميزان فارما للويندوز» بينزّل المثبّت MizanPharma-Setup.exe من إصدار جيت هب،
 * والمستخدم بيشغّله فيسطّب البرنامج بضغطة (اختصار + أيقونة + تسجيل إزالة).
 * الزرار الثانوي «تثبيت نسخة المتصفح» بيثبّت PWA من المتصفح (beforeinstallprompt) لو حد عايزها.
 */
(function () {
  "use strict";

  var SETUP_NAME = "MizanPharma-Setup.exe";
  var SETUP_URL = "https://github.com/adelsamir699-maker/adelsamir699-maker.github.io/releases/download/v1.0.9/" + SETUP_NAME;

  let deferredPrompt = null;

  function el(id) { return document.getElementById(id); }
  function hint() { return el("installHint"); }

  function isStandalone() {
    try {
      return (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
             window.navigator.standalone === true;
    } catch (e) { return false; }
  }

  function showHint(text) {
    const h = hint();
    if (!h) return;
    h.textContent = text;
    h.hidden = false;
  }

  /* ⬇️ تنزيل المثبّت: رابط مباشر (مش fetch) عشان الملف ينزل على القرص من غير ما يتحمّل في الذاكرة */
  function downloadSetup() {
    try {
      const a = document.createElement("a");
      a.href = SETUP_URL;
      a.download = SETUP_NAME;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      showHint("بدأ تنزيل المثبّت " + SETUP_NAME + " — لما يخلص اضغط عليه دبل كليك وكمّل التثبيت. لو المتصفح سأل عن الإذن اختار «احتفاظ / Keep».");
    } catch (e) {
      showHint("مقدرناش نبدأ التنزيل من هنا. افتح الرابط ده في كروم أو إيدج: " + SETUP_URL);
    }
  }

  function platformHint() {
    if (location.protocol === "file:") {
      return "تثبيت نسخة المتصفح بيتعمل من الرابط الرسمي على الإنترنت (مش من الملف مباشرة).";
    }
    const ua = (navigator.userAgent || "") + " " + (navigator.platform || "");
    const isIOS = /iphone|ipod/i.test(ua) || (/ipad/i.test(ua)) ||
                  (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
    const isAndroid = /android/i.test(ua);
    if (isIOS) {
      return "على الآيفون/الآيباد: دوس زرار المشاركة (⬆ Share) في سفاري، واختار «إضافة إلى الشاشة الرئيسية».";
    }
    if (isAndroid) {
      return "على أندرويد: افتح قائمة المتصفح (⋮) واختار «تثبيت التطبيق / Install app».";
    }
    return "متصفحك مبيفتحش نافذة تثبيت تلقائية. افتح قائمة المتصفح (⋮ أو ...) واختار «تثبيت ميزان فارما…» — وهيتم عمل اختصار بأيقونة البرنامج.";
  }

  function isInstalled() {
    return new Promise((resolve) => {
      try {
        if (navigator.getInstalledRelatedApps) {
          navigator.getInstalledRelatedApps().then((list) => resolve(!!(list && list.length))).catch(() => resolve(false));
          return;
        }
      } catch (e) { /* تجاهل */ }
      resolve(false);
    });
  }

  function wantsReinstall() {
    try { return location.search.indexOf("reinstall=1") !== -1; } catch (e) { return false; }
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    showHint("✅ تم تثبيت نسخة المتصفح — افتحها من الأيقونة، وأي نسخة أحدث بتنزل تلقائيًا عند التشغيل.");
  });

  function onPwaClick() {
    if (deferredPrompt) {
      try {
        deferredPrompt.prompt();
        deferredPrompt.userChoice.then((choice) => {
          deferredPrompt = null;
          if (choice && choice.outcome === "accepted") {
            showHint("✅ تم تثبيت نسخة المتصفح — افتحها من الأيقونة، والنسخة الأحدث تنزل تلقائيًا عند كل تشغيل.");
          }
        }).catch(() => { deferredPrompt = null; });
        return;
      } catch (e) { deferredPrompt = null; }
    }
    if (isStandalone()) {
      showHint("أنت فاتح البرنامج من أيقونة المتصفح نفسها — التثبيت بيتعمل من متصفح عادي. فتحنا لك الصفحة في نافذة جديدة.");
      try { window.open(location.origin + location.pathname + "?reinstall=1", "_blank"); } catch (e) { /* تجاهل */ }
      return;
    }
    isInstalled().then((installed) => {
      if (installed) {
        showHint("نسخة المتصفح مثبّتة فعلًا في سجل المتصفح. لو مسحت الأيقونة: قائمة المتصفح (⋮) ← «تثبيت التطبيق».");
      } else {
        showHint(platformHint());
      }
    });
  }

  function init() {
    const main = el("btnInstallApp");
    if (main) main.addEventListener("click", downloadSetup);
    const pwa = el("btnPwaInstall");
    if (pwa) pwa.addEventListener("click", onPwaClick);

    if ("serviceWorker" in navigator) {
      const secure = location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1";
      if (secure) {
        navigator.serviceWorker.register("sw.js").catch((e) => {
          console.warn("SW register failed:", e && e.message);
        });
      }
    }
    if (wantsReinstall() && !isStandalone()) {
      showHint("دوس «تثبيت نسخة المتصفح» واختار «تثبيت» من النافذة اللي هتظهر.");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
