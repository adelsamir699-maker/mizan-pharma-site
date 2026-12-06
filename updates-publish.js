/* ============================================================
   ميزان — نشر تحديث النسخة المكتبية بزرار واحد (بند ١)
   المالك بيفتح «إعدادات ونسخ احتياطي المالك» ← تبويب «تحديث النسخة المكتبية»:
   بيختار ملف البيان manifest.json + ملف الحزمة (.tar.gz) اللي طلعوا من
   لوحة إدارة النسخة المكتبية (موقّعين بمفتاح المالك)، والبرنامج:
     ١) يتأكد إن الحزمة هي اللي البيان بيشاور عليها (الاسم + الحجم + البصمة SHA-256)
     ٢) يدخل بحساب المالك بنفس اسم المستخدم بتاع الدخول العادي (مثال: adel) — مفتاح anon بس، مفيش service key في الصفحة
     ٣) يرفع الحزمة الأول وبعدها البيان (علشان العنوان ما يشاورش على ملف لسه ما وصلش)
     ٤) يقرأ البيان من العنوان العام ويتأكد إن اللي اترفع هو اللي في إيده
   التوقيع نفسه بيتفحص على جهاز العميل بمفتاح المالك العام — أي حزمة مش موقّعة بتترفض هناك.
   ============================================================ */
(function (root) {
  "use strict";

  var CFG = {
    url: "https://osjbbccckonfzhtjwsre.supabase.co",
    bucket: "mizan-updates",
    /* مشروع التحديثات ثابت ومستقل عن مشروع بيانات البرنامج — فارما مشروع تاني خالص */
    anon: "sb_publishable_u9qhTfK7EFDnqPnnbFpP_Q_1fLHkIIb",
    lsRefresh: "mizan_upd_refresh_v1",
    lsEmail: "mizan_upd_email_v1"
  };

  function hex(buf) {
    var b = new Uint8Array(buf), s = "";
    for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? "0" : "") + b[i].toString(16);
    return s;
  }
  function sha256Hex(data) { return root.crypto.subtle.digest("SHA-256", data).then(hex); }
  function cmpVer(a, b) {
    var x = String(a).split(".").map(Number), y = String(b).split(".").map(Number);
    for (var i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); }
    return 0;
  }
  function parseEnvelope(text) {
    var o;
    try { o = JSON.parse(text); } catch (e) { return { ok: false, reason: "bad_json" }; }
    if (!o || !o.manifest || typeof o.manifest !== "object" || !o.sig) return { ok: false, reason: "bad_manifest" };
    var m = o.manifest;
    if (!m.file || typeof m.file !== "string" || m.file.indexOf("..") >= 0 || /[\\/]/.test(m.file)) return { ok: false, reason: "bad_name" };
    if (!/^\d+\.\d+\.\d+$/.test(String(m.version || ""))) return { ok: false, reason: "bad_version" };
    if (!/^[0-9a-f]{64}$/i.test(String(m.sha256 || ""))) return { ok: false, reason: "bad_hash" };
    return { ok: true, env: o, manifest: m };
  }
  /* الحزمة لازم تكون هي اللي البيان بيشاور عليها: الاسم + الحجم + البصمة */
  function checkPair(env, file) {
    var m = env.manifest;
    if (file.name !== m.file) return Promise.resolve({ ok: false, reason: "name_mismatch", want: m.file, got: file.name });
    if (Number(m.size) !== Number(file.size)) return Promise.resolve({ ok: false, reason: "size_mismatch", want: m.size, got: file.size });
    return file.arrayBuffer().then(sha256Hex).then(function (h) {
      return h === String(m.sha256).toLowerCase() ? { ok: true, hash: h } : { ok: false, reason: "hash_mismatch", want: m.sha256, got: h };
    });
  }

  function postJson(url, body) {
    return root.fetch(url, {
      method: "POST",
      headers: { "apikey": CFG.anon, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.text().then(function (t) {
        var j = null; try { j = JSON.parse(t); } catch (e) { }
        return { ok: r.ok, status: r.status, json: j };
      });
    });
  }
  function authFail(r) {
    var j = r.json || {};
    return (j.error_description || j.msg || j.error || j.message || ("http_" + r.status));
  }
  function remember(j, email) {
    try {
      if (j.refresh_token) root.localStorage.setItem(CFG.lsRefresh, j.refresh_token);
      if (email) root.localStorage.setItem(CFG.lsEmail, email);
    } catch (e) { }
  }
  function forget() {
    try { root.localStorage.removeItem(CFG.lsRefresh); } catch (e) { }
  }
  /* اسم المستخدم زي الدخول العادي: adel ← adel@mizan.app */
  function toEmail(u) {
    u = String(u == null ? "" : u).trim().toLowerCase();
    if (!u) return "";
    return u.indexOf("@") >= 0 ? u : u + "@mizan.app";
  }
  function signIn(email, password) {
    return postJson(CFG.url + "/auth/v1/token?grant_type=password", { email: toEmail(email), password: password })
      .then(function (r) {
        if (!r.ok || !r.json || !r.json.access_token) { forget(); return { ok: false, reason: authFail(r) }; }
        remember(r.json, toEmail(email));
        return { ok: true, token: r.json.access_token };
      });
  }
  function refreshSession() {
    var rt = null;
    try { rt = root.localStorage.getItem(CFG.lsRefresh); } catch (e) { }
    if (!rt) return Promise.resolve({ ok: false, reason: "no_session" });
    return postJson(CFG.url + "/auth/v1/token?grant_type=refresh_token", { refresh_token: rt })
      .then(function (r) {
        if (!r.ok || !r.json || !r.json.access_token) { forget(); return { ok: false, reason: authFail(r) }; }
        remember(r.json, null);
        return { ok: true, token: r.json.access_token };
      });
  }
  /* بكلمة مرور جديدة يدخل بيها ويحفظ الجلسة، وبعد كده الجلسة المحفوظة تكفي */
  function getToken(email, password) {
    if (password) return signIn(email, password);
    return refreshSession().then(function (r) {
      if (r.ok) return r;
      return { ok: false, reason: r.reason === "no_session" ? "need_password" : r.reason };
    });
  }

  function encPath(name) { return String(name).split("/").map(encodeURIComponent).join("/"); }
  function putObject(token, name, blob, type, onProgress) {
    var url = CFG.url + "/storage/v1/object/" + CFG.bucket + "/" + encPath(name);
    var headers = { "apikey": CFG.anon, "Authorization": "Bearer " + token, "x-upsert": "true", "Content-Type": type };
    if (typeof root.XMLHttpRequest === "function") {
      return new Promise(function (resolve) {
        var xhr = new root.XMLHttpRequest();
        xhr.open("POST", url, true);
        Object.keys(headers).forEach(function (k) { xhr.setRequestHeader(k, headers[k]); });
        if (xhr.upload && onProgress) {
          xhr.upload.onprogress = function (e) { if (e.lengthComputable) onProgress(Math.round(e.loaded / e.total * 100)); };
        }
        xhr.onload = function () {
          var j = null; try { j = JSON.parse(xhr.responseText); } catch (e) { }
          if (xhr.status >= 200 && xhr.status < 300) resolve({ ok: true, key: (j && j.Key) || name });
          else resolve({ ok: false, reason: (j && (j.message || j.error)) || ("http_" + xhr.status), status: xhr.status });
        };
        xhr.onerror = function () { resolve({ ok: false, reason: "net_failed" }); };
        xhr.send(blob);
      });
    }
    return root.fetch(url, { method: "POST", headers: headers, body: blob }).then(function (r) {
      return r.text().then(function (t) {
        var j = null; try { j = JSON.parse(t); } catch (e) { }
        if (r.ok) return { ok: true, key: (j && j.Key) || name };
        return { ok: false, reason: (j && (j.message || j.error)) || ("http_" + r.status), status: r.status };
      });
    });
  }

  function publicUrl(name) { return CFG.url + "/storage/v1/object/public/" + CFG.bucket + "/" + encPath(name); }
  /* مجلد كل منتج جوه البكت: mizan/ و pharma/ — وميزان كمان بيتكتب في الجذر (root)
     علشان النسخ اللي اتسلّمت قبل التقسيم (بتقرأ manifest.json من الجذر) تفضل تلاقي تحديثها. */
  function targets(product) {
    return product === "pharma" ? ["pharma/"] : ["mizan/", ""];
  }
  function currentPublished(prefix) {
    var pre = prefix === undefined ? "" : String(prefix);
    return root.fetch(publicUrl(pre + "manifest.json") + "?t=" + Date.now(), { cache: "no-store" })
      .then(function (r) {
        if (r.status === 400 || r.status === 404) return { ok: true, none: true };
        if (!r.ok) return { ok: false, reason: "http_" + r.status };
        return r.text().then(function (t) {
          var p = parseEnvelope(t);
          if (!p.ok) return { ok: false, reason: p.reason };
          return { ok: true, manifest: p.manifest };
        });
      })
      .catch(function () { return { ok: false, reason: "net_failed" }; });
  }

  /* النشر: فحص ← دخول ← رفع الحزمة ← رفع البيان ← تأكيد من العنوان العام */
  function publish(o) {
    o = o || {};
    var env = o.env, file = o.file;
    return checkPair(env, file).then(function (c) {
      if (!c.ok) return { ok: false, step: "check", reason: c.reason, want: c.want, got: c.got };
      return getToken(o.email, o.password).then(function (t) {
        if (!t.ok) return { ok: false, step: "auth", reason: t.reason };
        var pre = targets(env.manifest.product);
        var blob = new root.Blob([o.envText], { type: "application/json" });
        /* كل مجلد: الحزمة الأول وبعدها البيان — والجذر (لميزان) آخر واحد علشان العنوان
           ما يشاورش على حزمة لسه ما وصلتش لو حصل قطع في النص */
        var chain = Promise.resolve({ ok: true });
        pre.forEach(function (prefix) {
          chain = chain.then(function (prev) {
            if (!prev.ok) return prev;
            if (o.onProgress) o.onProgress("payload", 0, prefix);
            return putObject(t.token, prefix + env.manifest.file, file, "application/gzip", function (p) {
              if (o.onProgress) o.onProgress("payload", p, prefix);
            }).then(function (u1) {
              if (!u1.ok) return { ok: false, step: "upload_package", reason: u1.reason, prefix: prefix };
              return putObject(t.token, prefix + "manifest.json", blob, "application/json", function (p) {
                if (o.onProgress) o.onProgress("manifest", p, prefix);
              }).then(function (u2) {
                if (!u2.ok) return { ok: false, step: "upload_manifest", reason: u2.reason, prefix: prefix };
                return { ok: true };
              });
            });
          });
        });
        return chain.then(function (r) {
          if (!r.ok) return r;
          return currentPublished(pre[0]).then(function (v) {
            if (!v.ok || v.none || !v.manifest || String(v.manifest.sha256).toLowerCase() !== String(env.manifest.sha256).toLowerCase()) {
              return { ok: false, step: "verify", reason: (v && v.reason) || "readback_mismatch" };
            }
            return { ok: true, version: env.manifest.version, product: env.manifest.product, file: env.manifest.file, sha256: env.manifest.sha256, url: publicUrl(pre[0] + "manifest.json") };
          });
        });
      });
    });
  }

  root.MizanPublish = {
    CFG: CFG, parseEnvelope: parseEnvelope, checkPair: checkPair, cmpVer: cmpVer,
    signIn: signIn, refreshSession: refreshSession, getToken: getToken,
    publish: publish, currentPublished: currentPublished, publicUrl: publicUrl, forget: forget,
    targets: targets, encPath: encPath
  };

  /* ---------------- واجهة التبويب (لو موجودة في الصفحة) ---------------- */
  if (typeof root.document === "undefined") return;
  /* كل موقع بيتحكم في نسخته المكتبية بس: موقع ميزان ← ميزان PC، موقع فارما ← فارما PC. */
  var OWN = (root.location && String(root.location.pathname).indexOf("mizan-pharma") !== -1) ? "pharma" : "mizan";
  var OWN_AR = OWN === "pharma" ? "ميزان فارما" : "ميزان المكتبي";
  function el(id) { return root.document.getElementById(id); }
  function say(txt, kind) {
    var b = el("updResult");
    if (!b) return;
    b.textContent = txt;
    b.style.color = kind === "bad" ? "#B91C1C" : kind === "good" ? "#047857" : "";
    b.style.fontWeight = kind ? "700" : "";
  }
  function lineFor(label, prefix) {
    return currentPublished(prefix).then(function (r) {
      if (!r.ok) return label + ": مش قادر أقرأ (" + r.reason + ")";
      if (r.none) return label + ": مافيش تحديث منشور";
      var m = r.manifest;
      return label + ": إصدار " + m.version + " — " + m.file + " (" + (Math.round(Number(m.size) / 1048576 * 10) / 10) + " م.ب)";
    });
  }
  function cloudState() {
    var b = el("updCloudState");
    if (!b) return;
    b.textContent = "… جاري القراءة";
    Promise.all([lineFor(OWN_AR, OWN + "/")]).then(function (lines) {
      b.textContent = lines.join(" • ");
    });
  }
  var picked = { env: null, envText: "", file: null };
  function readPicked() {
    var mf = el("updManifestFile"), pf = el("updPayloadFile");
    picked.env = null; picked.envText = ""; picked.file = null;
    if (!mf || !mf.files || !mf.files[0]) return Promise.resolve({ ok: false, reason: "no_manifest" });
    if (!pf || !pf.files || !pf.files[0]) return Promise.resolve({ ok: false, reason: "no_package" });
    var f = mf.files[0];
    return f.text().then(function (txt) {
      var p = parseEnvelope(txt);
      if (!p.ok) return { ok: false, reason: p.reason };
      if (String(p.manifest.product) !== OWN) return { ok: false, reason: "wrong_product" };
      picked.env = p.env; picked.envText = txt; picked.file = pf.files[0];
      return { ok: true, manifest: p.manifest };
    });
  }
  var REASONS = {
    no_manifest: "اختار ملف البيان manifest.json الأول",
    no_package: "اختار ملف الحزمة (.tar.gz)",
    bad_json: "ملف البيان مش JSON سليم",
    bad_manifest: "الملف ده مش بيان تحديث ميزان (لازم يكون فيه manifest و sig)",
    bad_name: "اسم الحزمة جوه البيان غير صالح",
    bad_version: "رقم الإصدار جوه البيان غير صالح",
    bad_hash: "بصمة الحزمة جوه البيان غير صالحة",
    name_mismatch: "ملف الحزمة اللي اخترته مش هو اللي البيان بيشاور عليه",
    size_mismatch: "حجم ملف الحزمة مختلف عن اللي في البيان",
    hash_mismatch: "بصمة ملف الحزمة مختلفة عن البيان — الملف ناقص أو اتغيّر",
    need_user: "اكتب اسم المستخدم بتاعك (adel)",
    need_password: "اكتب كلمة مرور حساب النشر",
    no_session: "اكتب كلمة مرور حساب النشر",
    net_failed: "الشبكة قطعت — جرّب تاني",
    wrong_product: "الحزمة دي لمنتج تاني. الموقع ده بيتحكم في " + OWN_AR + " بس — انشرها من الموقع بتاعها.",
    readback_mismatch: "الرفع تم بس القراءة من العنوان العام رجّعت حاجة تانية"
  };
  function why(r) {
    if (!r) return "خطأ غير معروف";
    if (REASONS[r.reason]) return REASONS[r.reason] + (r.got ? " (" + r.got + ")" : "");
    return "خطأ: " + r.reason;
  }
  function doCheck() {
    say("… جاري فحص الحزمة");
    return readPicked().then(function (p) {
      if (!p.ok) { say(why(p), "bad"); return null; }
      return checkPair(picked.env, picked.file).then(function (c) {
        if (!c.ok) { say(why(c), "bad"); return null; }
        var m = p.manifest;
        say("الحزمة سليمة ومطابقة للبيان: إصدار " + m.version + " — " + m.file + " — " + (Math.round(Number(m.size) / 1048576 * 10) / 10) + " م.ب", "good");
        return currentPublished(targets(m.product)[0]).then(function (v) {
          if (v.ok && !v.none && v.manifest && cmpVer(m.version, v.manifest.version) <= 0) {
            say("تحذير: الإصدار " + m.version + " مش أعلى من المنشور (" + v.manifest.version + ") — العملاء مش هيتحدّثوا", "bad");
          }
          return { manifest: m };
        });
      });
    });
  }
  function doPublish() {
    say("… جاري الفحص والدخول والرفع");
    return readPicked().then(function (p) {
      if (!p.ok) { say(why(p), "bad"); return; }
      var emailEl = el("updEmail"), passEl = el("updPass");
      var email = emailEl && emailEl.value ? emailEl.value.trim() : "";
      var pass = passEl && passEl.value ? passEl.value : "";
      if (!email) { say(why({ reason: "need_user" }), "bad"); return; }
      publish({
        env: picked.env, envText: picked.envText, file: picked.file, email: email, password: pass,
        onProgress: function (stage, pct, prefix) {
          var where = prefix ? " (" + (prefix || "الجذر") + ")" : "";
          say((stage === "payload" ? "… رفع الحزمة " : "… رفع البيان ") + pct + "%" + where);
        }
      }).then(function (r) {
        if (!r.ok) { say(why(r) + (r.step ? " [" + r.step + "]" : ""), "bad"); return; }
        if (passEl) passEl.value = "";
        say("تم النشر ✅ " + (r.product === "pharma" ? "فارما" : "ميزان المكتبي") + " إصدار " + r.version + " — " + r.file + " — البصمة " + String(r.sha256).slice(0, 12) + "… — العملاء هيشوفوه في أول فتحة للبرنامج", "good");
        cloudState();
      });
    }).catch(function (x) { say("خطأ: " + ((x && x.message) || x), "bad"); });
  }
  function wire() {
    var c = el("btnUpdCheck"), p = el("btnUpdPublish");
    if (c) c.addEventListener("click", doCheck);
    if (p) p.addEventListener("click", doPublish);
    try {
      var tt = root.document.querySelector('[data-pane="supd"] .panel-title');
      if (tt) tt.textContent = "🖥️ نشر تحديث للنسخة المكتبية (" + OWN_AR + " PC)";
    } catch (e0) { }
    var em = el("updEmail");
    if (em) {
      try {
        var s = root.localStorage.getItem(CFG.lsEmail);
        /* أي حساب نشر قديم مؤقت (updates@mizan-adel.app) مايتحطش — الحساب بقى حساب المالك */
        if (s && !/@mizan-adel\.app$/.test(s)) em.value = s;
      } catch (e) { }
    }
    var tabs = root.document.querySelectorAll('#setTabs .tab-btn');
    for (var i = 0; i < tabs.length; i++) {
      (function (t) {
        t.addEventListener("click", function () { if (t.getAttribute("data-tab") === "supd") setTimeout(cloudState, 300); });
      })(tabs[i]);
    }
    if (el("updCloudState")) setTimeout(cloudState, 1200);
  }
  if (root.document.readyState === "loading") root.document.addEventListener("DOMContentLoaded", function () { setTimeout(wire, 1200); });
  else setTimeout(wire, 1200);
})(typeof window !== "undefined" ? window : globalThis);
