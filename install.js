/* install.js — شاشة الدخول: تثبيت نسخة المتصفح (PWA) + تسجيل الـ service worker.
 *
 * 🧾 بناء 478: مثبّت الويندوز اتشال من شاشة الدخول بقرار المالك — البيع والترخيص من عنده،
 * والمثبّت بيتبعت للعميل من لوحة المالك مع ملف الترخيص. اللي فاضل هنا: زرار «تثبيت نسخة المتصفح».
 */
(function () {
  "use strict";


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

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    showHint("✅ تم تثبيت نسخة المتصفح — افتحها من الأيقونة، وأي نسخة أحدث بتنزل تلقائيًا عند التشغيل.");
  });

  function onPwaClick() {
    /* ممنوع نفتح أي تاب أو نافذة جديدة: التثبيت يتم من نفس التاب بنافذة كروم،
       ولو مش متاح بنعرض الإرشاد في نفس الصفحة. */
    if (deferredPrompt) {
      try {
        deferredPrompt.prompt();
        deferredPrompt.userChoice.then((choice) => {
          deferredPrompt = null;
          if (choice && choice.outcome === "accepted") {
            showHint("✅ تم تثبيت نسخة المتصفح — افتحها من أيقونة البرنامج، والنسخة الأحدث بتنزل تلقائيًا عند كل تشغيل.");
          } else {
            showHint("ما اتعملش تثبيت. جرّب تاني من قائمة المتصفح: «تثبيت التطبيق / Install app».");
          }
        }).catch(() => { deferredPrompt = null; });
        return;
      } catch (e) { deferredPrompt = null; }
    }
    isInstalled().then((installed) => {
      if (installed || isStandalone()) {
        showHint("نسخة المتصفح مثبتة على الجهاز ده بالفعل — افتحها من أيقونة البرنامج على سطح المكتب. لو مسحت الأيقونة: افتح قائمة المتصفح (⋮) واختار «تثبيت التطبيق» وهيترجع بنفس بياناتك.");
      } else {
        showHint(platformHint());
      }
    });
  }

  function init() {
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
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
