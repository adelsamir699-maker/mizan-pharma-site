/* theme.js — مظهر البرنامج (كلاسيك / عصرى Light-Dark) + قالب طباعة الفاتورة.
   مبدأ التصميم: ملف مستقل بدون أي لمس لمنطق البرنامج (app.js/data.js/cloud.js ما اتغيّروش).
   - الكلاسيك = الافتراضي: ما بيتحمّل أي CSS إضافي ولا بيتغيّر أي attribute.
   - الاختيار بيتحفظ لكل مؤسسة على السيرفر (organizations.ui_theme عبر RPC mizan_org_set_theme، لصاحب الشركة بس)
     وبيتتابع على كل الأجهزة؛ نسخة محلية في localStorage (mizan_theme_v1) للتشغيل السريع قبل وصول بيانات المؤسسة.
   - الملف مش بيقرأ ولا بيكتب أي بيانات محاسبية. */
(function () {
  "use strict";
  var LS_KEY = "mizan_theme_v1";
  var CSS_ID = "asriThemeCss";
  var CSS_HREF = "theme-asri.css?v=" + (window.MIZAN_BUILD || "t");
  var root = document.documentElement;

  function orgId() {
    try { return localStorage.getItem("mizan_state_org_v1") || localStorage.getItem("mizan_src_org") || ""; } catch (e) { return ""; }
  }
  function loggedIn() {
    var u = document.getElementById("userInfo");
    var t = u ? (u.textContent || "") : "";
    return t.indexOf("في انتظار الدخول") === -1 && t.trim() !== "";
  }
  function readAll() {
    try { var o = JSON.parse(localStorage.getItem(LS_KEY) || "{}"); return (o && typeof o === "object") ? o : {}; } catch (e) { return {}; }
  }
  var srv = { org: "", cfg: null, state: "none" }; // state: none | loading | done
  function realOrg() {
    try { var a = DATA.accessInfo && DATA.accessInfo(); if (a && a.org_id) return a.org_id; var o = DATA.org && DATA.org(); if (o && o.id) return o.id; } catch (e) { }
    return "";
  }
  function serverCfg() { return srv.cfg; }
  function fetchServer() {
    var id = realOrg();
    if (!id || !window.DATA || !DATA.client) return;
    if (srv.org === id && srv.state !== "none") return;
    srv = { org: id, cfg: null, state: "loading" };
    Promise.resolve(DATA.client().from("organizations").select("ui_theme").eq("id", id).maybeSingle()).then(function (r) {
      var t = r && r.data && r.data.ui_theme;
      srv.cfg = (t && typeof t === "object") ? t : null; srv.state = "done";
      apply();
    }).catch(function () { srv.state = "done"; });
  }
  function canEdit() {
    try {
      var p = DATA.getProfile && DATA.getProfile();
      var a = DATA.accessInfo ? DATA.accessInfo() : null;
      return !!((p && p.role === "admin") || (a && (a.role === "admin" || a.is_superadmin === true)) || (p && p.is_superadmin === true));
    } catch (e) { return false; }
  }
  function readCfg(org) {
    var sc = serverCfg();
    var c = sc || readAll()[org] || {};
    if (sc) { var all = readAll(); if (JSON.stringify(all[org]) !== JSON.stringify(sc)) { all[org] = sc; try { localStorage.setItem(LS_KEY, JSON.stringify(all)); } catch (e) { } } }
    return {
      theme: c.theme === "asri" ? "asri" : "classic",
      variant: c.variant === "dark" ? "dark" : "light",
      inv: (c.inv === "compact" || c.inv === "modern") ? c.inv : "classic"
    };
  }
  function writeCfg(org, cfg) {
    if (!org) return;
    var all = readAll();
    all[org] = cfg;
    try { localStorage.setItem(LS_KEY, JSON.stringify(all)); } catch (e) { }
  }
  function ensureCss() {
    if (document.getElementById(CSS_ID) || document.getElementById("__asri")) return;
    var l = document.createElement("link");
    l.rel = "stylesheet"; l.id = CSS_ID; l.href = CSS_HREF;
    document.head.appendChild(l);
  }
  function clearAttrs() {
    root.removeAttribute("data-theme");
    root.removeAttribute("data-variant");
  }
  function applyInv(cfg) {
    var p = document.getElementById("invoicePage");
    if (!p) return;
    if (cfg.inv === "classic") p.removeAttribute("data-tpl"); else p.setAttribute("data-tpl", cfg.inv);
  }
  function apply() {
    if (!loggedIn()) { clearAttrs(); applyInv({ inv: "classic" }); srv = { org: "", cfg: null, state: "none" }; return; }
    fetchServer();
    var cfg = readCfg(orgId());
    if (cfg.theme === "asri") {
      ensureCss();
      root.setAttribute("data-theme", "asri");
      root.setAttribute("data-variant", cfg.variant);
    } else {
      clearAttrs();
    }
    applyInv(cfg);
    refreshPicker();
  }

  /* ---------- أداة الاختيار داخل «إعدادات مؤسستك» ---------- */
  var PICK_CSS =
    "#themeBox .thm-row{display:flex;gap:10px;flex-wrap:wrap;margin:8px 0}" +
    "#themeBox .thm-card{flex:1;min-width:170px;border:2px solid #CBD5E1;border-radius:10px;padding:10px 12px;cursor:pointer;background:#fff;color:#0F172A;text-align:right;font-family:inherit;font-size:13px;font-weight:bold}" +
    "#themeBox .thm-card.on{border-color:#2563EB;box-shadow:0 0 0 3px rgba(37,99,235,.18)}" +
    "#themeBox .thm-card small{display:block;font-weight:normal;color:#64748B;margin-top:3px}" +
    "#themeBox .thm-sub{margin-top:6px;font-size:12px;color:#475569}" +
    "html[data-theme=asri][data-variant=dark] #themeBox .thm-card{background:#0E1620;color:#E5ECF4;border-color:#2C3B4B}" +
    "html[data-theme=asri][data-variant=dark] #themeBox .thm-card small,html[data-theme=asri][data-variant=dark] #themeBox .thm-sub{color:#A5B5C8}" +
    "html[data-theme=asri][data-variant=dark] #themeBox .thm-card.on{border-color:#2B7BC6}";
  function ensurePickCss() {
    if (document.getElementById("themePickCss")) return;
    var s = document.createElement("style"); s.id = "themePickCss"; s.textContent = PICK_CSS; document.head.appendChild(s);
  }
  function card(attr, val, title, sub, on) {
    return '<button type="button" class="thm-card' + (on ? " on" : "") + '" data-' + attr + '="' + val + '">' + title + (sub ? "<small>" + sub + "</small>" : "") + "</button>";
  }
  function buildBox() {
    var view = document.getElementById("viewClientSettings");
    if (!view) return null;
    var box = document.getElementById("themeBox");
    if (box) return box;
    ensurePickCss();
    box = document.createElement("div");
    box.className = "sett-box"; box.id = "themeBox"; box.style.marginBottom = "12px";
    var anchor = document.getElementById("docRootBox");
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(box, anchor.nextSibling);
    else view.insertBefore(box, view.firstChild);
    box.addEventListener("click", function (ev) {
      var t = ev.target.closest ? ev.target.closest(".thm-card") : null;
      if (!t) return;
      var org = orgId(); if (!org) return;
      var cfg = readCfg(org);
      if (t.dataset.theme) cfg.theme = t.dataset.theme;
      if (t.dataset.variant) cfg.variant = t.dataset.variant;
      if (t.dataset.inv) cfg.inv = t.dataset.inv;
      if (!canEdit()) { return; }
      var prev = readAll()[org]; var prevSrv = srv.cfg;
      var invS = cfg.inv === "classic" ? "current" : cfg.inv;
      srv.cfg = { theme: cfg.theme, variant: cfg.variant, inv: invS };
      writeCfg(org, cfg);
      apply();
      var note = document.getElementById("themeNote");
      if (window.DATA && DATA.client) {
        Promise.resolve(DATA.client().rpc("mizan_org_set_theme", { p_theme: cfg.theme, p_variant: cfg.variant, p_inv: cfg.inv === "classic" ? "current" : cfg.inv })).then(function (r) {
          if (r && r.error) throw r.error;
          if (note) { note.textContent = "✅ تم الحفظ لمؤسستك على كل الأجهزة"; }
        }).catch(function (e) {
          srv.cfg = prevSrv;
          var all = readAll(); if (prev) all[org] = prev; else delete all[org];
          try { localStorage.setItem(LS_KEY, JSON.stringify(all)); } catch (x) { }
          apply();
          var n2 = document.getElementById("themeNote");
          if (n2) n2.textContent = "⚠️ تعذّر الحفظ على السيرفر: " + ((e && e.message) || e);
        });
      }
    });
    return box;
  }
  function refreshPicker() {
    var view = document.getElementById("viewClientSettings");
    if (!view || view.hidden) return;
    var box = buildBox(); if (!box) return;
    var cfg = readCfg(orgId());
    if (!canEdit()) { box.hidden = true; box.innerHTML = ""; return; }
    box.hidden = false;
    box.innerHTML =
      '<div class="panel-title">🎨 مظهر البرنامج وقالب طباعة الفاتورة</div>' +
      '<p class="login-sub">الاختيار بيتطبّق فورًا ويتحفظ لمؤسستك على كل الأجهزة، وصاحب الشركة بس هو اللي يغيّره. الأرقام والحسابات والفواتير واحدة في كل المظاهر، المتغيّر الشكل بس.</p>' +
      '<div class="thm-row">' +
      card("theme", "classic", "كلاسيك", "الشكل الحالي بدون أي تغيير (القائمة من فوق)", cfg.theme === "classic") +
      card("theme", "asri", "عصرى", "شكل جديد، القائمة على اليمين", cfg.theme === "asri") +
      "</div>" +
      (cfg.theme === "asri"
        ? '<div class="thm-sub">وضع «عصرى»:</div><div class="thm-row">' +
          card("variant", "light", "Light", "", cfg.variant === "light") +
          card("variant", "dark", "Dark", "", cfg.variant === "dark") + "</div>"
        : "") +
      '<div class="thm-sub">قالب طباعة الفاتورة:</div><div class="thm-row">' +
      card("inv", "classic", "الحالي", "الشكل المعتاد", cfg.inv === "classic") +
      card("inv", "compact", "مبسّط", "أبيض وأسود، أخف حبرًا", cfg.inv === "compact") +
      card("inv", "modern", "عصرى", "ترويسة ملوّنة وجدول مرتّب", cfg.inv === "modern") +
      '</div><div class="thm-sub" id="themeNote"></div>';
  }

  function boot() {
    apply();
    var tries = 0, tm = setInterval(function () { apply(); if (++tries > 30 || serverCfg() !== null) clearInterval(tm); }, 1000);
    var u = document.getElementById("userInfo");
    if (u && window.MutationObserver) new MutationObserver(apply).observe(u, { childList: true, characterData: true, subtree: true });
    var v = document.getElementById("viewClientSettings");
    if (v && window.MutationObserver) new MutationObserver(function () { if (!v.hidden) refreshPicker(); }).observe(v, { attributes: true, attributeFilter: ["hidden"] });
    window.addEventListener("storage", function (e) { if (e.key === LS_KEY || e.key === "mizan_state_org_v1") apply(); });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
  window.MizanTheme = { apply: apply, config: function () { return readCfg(orgId()); } };
})();
