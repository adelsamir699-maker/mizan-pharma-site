// ============================================================
// ميزان - طبقة المزامنة مع قاعدة البيانات المركزية
// تحوّل بيانات البرنامج (الموجودة في الذاكرة) إلى/من جداول Supabase
// بمعرّفات ثابتة (deterministic) حتى لا تتكاثر السجلات
// ============================================================
(function () {
  "use strict";

  function hexHash(s) {
    var x = 2166136261;
    for (var i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619) >>> 0; }
    return x >>> 0;
  }
  function devIdent() {
    try { return (DATA && DATA.deviceId && DATA.deviceId()) || ""; } catch (e) { return ""; }
  }
  /* هوية الصف على السحابة فيها هوية الجهاز: جهازين مستحيل ينتجوا نفس الـid حتى لو
     الرقم المحلي اتقاطع (بلوك مشترك أو أجهزة أوفلاين). الصفوف القديمة بالنظام القديم
     (نسخة 4) بتتقري زي ما هي، والجديدة بنسخة 5. */
  function detUuidV4(table, localId, org) {
    var a = (hexHash(org) >>> 0).toString(16).padStart(8, "0");
    var b = (hexHash(org + ":" + table) >>> 0).toString(16).padStart(8, "0");
    var c = (hexHash(org + ":" + table + ":" + localId) >>> 0).toString(16).padStart(8, "0");
    var tail = Number(localId).toString(16).padStart(12, "0").slice(-12);
    return a.slice(0, 8) + "-" + b.slice(0, 4) + "-4" + b.slice(4, 7) + "-" + c.slice(0, 4) + "-" + tail;
  }
  function detUuid(table, localId) {
    var org = (DATA && DATA.orgId && DATA.orgId()) || "n";
    var dev = devIdent();
    if (!dev) return detUuidV4(table, localId, org);
    var a = (hexHash(org) >>> 0).toString(16).padStart(8, "0");
    var b = (hexHash(org + ":" + table) >>> 0).toString(16).padStart(8, "0");
    var c = (hexHash(org + ":" + table + ":" + localId + ":" + dev) >>> 0).toString(16).padStart(8, "0");
    var tail = Number(localId).toString(16).padStart(12, "0").slice(-12);
    return a.slice(0, 8) + "-" + b.slice(0, 4) + "-5" + b.slice(4, 7) + "-" + c.slice(0, 4) + "-" + tail;
  }
  // 🆕 ترحيل ٣٤: استرجاع الرقم المحلي من الـ uuid.detUuid رقم حتمي آخر ١٢ خانة فيه = الرقم المحلي.
  //    لو السطر فقد local_id على السحابة (ده كان بيحصل من شاشة الضبط)، بنعيد الرقم من الـ id
  //    ourselves — بس بعد ما نتأكد إن الـ id فعلاً متولّد من نفس الرقم (مش uuid عشوائي).
  function localIdFromUuid(table, id) {
    if (!id || typeof id !== "string") return null;
    var parts = id.split("-");
    var tail = parts[parts.length - 1];
    if (!/^[0-9a-f]{12}$/.test(tail)) return null;
    var n = Number.parseInt(tail, 16);
    if (!Number.isFinite(n) || n <= 0 || n > Number.MAX_SAFE_INTEGER) return null;      // 🛡 بناء 142: الأرقام من أرضية الأجهزة (≈998 مليون) لازم تتسترجع؛ الإثبات الحقيقي هو مطابقة detUuid تحت
    var low = id.toLowerCase();
    if (detUuid(table, n) === low) return n;                       // نفس الجهاز (5) أو صف قديم (4)
    if (detUuidV4(table, n, (DATA && DATA.orgId && DATA.orgId()) || "n") === low) return n;
    /* صف جهاز تاني بالنظام الجديد: الرقم في آخر ١٢ خانة، وبنتحقق إن الشركة والجدول صح (a و b) والنسخة 5 */
    var ps = low.split("-");
    if (ps.length === 5 && ps[2].charAt(0) === "5") {
      var org = (DATA && DATA.orgId && DATA.orgId()) || "n";
      var a = (hexHash(org) >>> 0).toString(16).padStart(8, "0");
      var b = (hexHash(org + ":" + table) >>> 0).toString(16).padStart(8, "0");
      if (ps[0] === a.slice(0, 8) && ps[1] === b.slice(0, 4) && ps[2].slice(1) === b.slice(4, 7)) return n;
    }
    return null;
  }

  // 🧱 بناء 470: رقم محلي اصطناعي ثابت لصف سحابي معرّفه عشوائي (مش متولّد من رقم محلي).
  //    سالب عشان مايتصادمش مع أرقام الأجهزة ومايرفعش أرضية ترقيم القيود.
  function syntheticLocalId(table, id) {
    var h = (hexHash(String(table) + ":" + String(id || "")) >>> 0) % 1000000000;
    return -(h + 1);
  }

  // تاريخ المستند: النص الفاضي بيكسر عمود date في السحابة (والدورة كلها بتفشل) → بلا تاريخ = null
  function docDate(r) {
    var d = r.invoiceDate || r.date || r.returnDate || r.docDate || "";
    d = String(d).trim();
    return d ? d.slice(0, 10) : null;
  }
  // 🧼 بناء 243: تنظيف التاريخ القادم من السحابة لضمان YYYY-MM-DD بدون أي توقيت أو فارق زمني
  function cleanDate(d) {
    if (!d) return "";
    var s = String(d).trim();
    return s.length >= 10 ? s.slice(0, 10) : s;
  }

  // 🔗 رقم الطرف (عميل/مورد/صنف/خزينة) بين الأجهزة: بيتخزن كنص = local_id بتاعه.
  //    من غير الرقم ده الجهاز التاني بيشوف الاسم بس → الفاتورة بتقطع صلة صاحبها،
  //    والمتاح للرجوع ووسم المرتجع وكشف حساب الفاتورة كلهم بيتعطلوا.
  function localIdStr(v) {
    if (v === null || v === undefined || v === "") return "";
    var n = Number(v);
    return Number.isNaN(n) ? String(v) : String(n);
  }
  function localIdNum(v) {
    if (v === null || v === undefined || v === "") return null;
    var n = Number(v);
    return Number.isNaN(n) ? null : n;
  }

  // 🧾 رقم سطر الصنف جوه الفاتورة: على السحابة بيخزن مركّب (رقم الأب × 1000 + ترتيب السطر)
  //    عشان ما يتعارضش مع فاتورة تانية. هنا نفكّه لرقم السطر الأصلي (1، 2، 3...).
  //    السطور القديمة اللي أرقامها صغيرة بتفضل زي ما هي.
  function decodeItemLocalId(v) {
    var lid = Number(v) || 0;
    if (!lid) return lid;
    return (lid % 1000) || lid;
  }

  // عمود الأب في كل جدول أصناف/أسطر
  var PARENT_OF = {
    sale_items: "sale_id", purchase_items: "purchase_id",
    sale_return_items: "return_id", purchase_return_items: "return_id",
    journal_lines: "entry_id"
  };

  // 🗂 السطور اللي الجهاز ده شافها فعلًا في آخر تنزيل (local_id -> uuid السحابي).
  // الحذف السحابي بيتم بس للسطور دي: جهاز ما يشوفش سطر قط لا يمسحه.
  /* 🧱 بناء 352: نسخة احتياطية لصاحب الشركة — بيانات شركته **بس**، مقروءة من السحابة.
     الحصر مضمون بالبناء: كل جدول رئيسي بيتقرا بـ org_id = شركة المستخدم (pagedReadAll)،
     وجداول السطور بتتقرا بأبوها من PARENT_OF ⇒ مستحيل تدخل بيانات شركة تانية. */
  function clientExport() {
    var client = DATA.client();
    var org = cloudOrgId();
    if (!client || !org) return Promise.reject(new Error("مفيش اتصال بالسحابة"));
    var PARENTS = ["products", "customers", "suppliers", "sales", "purchases", "sale_returns",
      "purchase_returns", "treasury", "customer_txs", "supplier_txs", "journal_entries", "vouchers",
      "checks", "fixed_assets", "cashier_shifts", "car_trips", "categories", "units", "warehouses"];
    var pack = { exportedAt: new Date().toISOString(), orgId: org, org: null, tables: {} };
    function chunks(ids, n) { var out = []; for (var i = 0; i < ids.length; i += n) out.push(ids.slice(i, i + n)); return out; }
    function readChildren(tbl, fk, ids) {
      if (!ids.length) return Promise.resolve([]);
      var acc = [];
      return chunks(ids, 150).reduce(function (p, part) {
        return p.then(function () {
          return client.from(tbl).select("*").in(fk, part).then(function (r) {
            if (r.error) throw r.error;
            acc = acc.concat(r.data || []);
          });
        });
      }, Promise.resolve()).then(function () { return acc; });
    }
    var chain = Promise.resolve();
    PARENTS.forEach(function (t) {
      chain = chain.then(function () {
        return pagedReadAll(t, { select: "*", pageSize: 1000 }).then(function (rd) {
          pack.tables[t] = (rd && rd.ok && rd.rows) ? rd.rows : [];
        }).catch(function () { pack.tables[t] = []; });
      });
    });
    chain = chain.then(function () {
      return client.from("organizations").select("*").eq("id", org).limit(1).then(function (r) {
        if (!r.error && r.data && r.data[0]) pack.org = r.data[0];
      }).catch(function () { });
    });
    [["sale_items", PARENT_OF.sale_items, "sales"],
     ["purchase_items", PARENT_OF.purchase_items, "purchases"],
     ["sale_return_items", PARENT_OF.sale_return_items, "sale_returns"],
     ["purchase_return_items", PARENT_OF.purchase_return_items, "purchase_returns"],
     ["journal_lines", PARENT_OF.journal_lines, "journal_entries"]].forEach(function (c) {
      chain = chain.then(function () {
        var ids = (pack.tables[c[2]] || []).map(function (r) { return r.id; }).filter(Boolean);
        return readChildren(c[0], c[1], ids).then(function (rows) { pack.tables[c[0]] = rows; })
          .catch(function () { pack.tables[c[0]] = []; });
      });
    });
    return chain.then(function () { return pack; });
  }

  function seenIds(name) {
    var m = (W.idMap && W.idMap[name]) || {};
    var s = {};
    Object.keys(m).forEach(function (k) { if (m[k]) s[m[k]] = 1; });
    return s;
  }
  function rememberIds(name, rows) {
    W.idMap = W.idMap || {};
    var m = W.idMap[name] || (W.idMap[name] = {});
    (rows || []).forEach(function (r) {
      if (r && r.id != null && r.local_id != null) m[Number(r.local_id)] = r.id;
    });
  }
  // 🛡 حد أقصى للحذف في عملية واحدة (حماية لو جهاز حاله ناقص)
  function capDeletes(what, count, haveCount) {
    var max = Math.max(5, Math.floor((haveCount || 0) * 0.25));
    if (count > max) {
      console.warn("sync guard: تجاوز حد الحذف الآمن", what, count, haveCount);
      return false;
    }
    return true;
  }
  // 🛡🛡 حارس «المسح الكامل»: جهاز حاله فاضي خالص والسحابة فيها أكتر من سطر = ده مش مستخدم
  //    مسح مستنداته، ده جهاز فقد بياناته (أو لسه ما نزّلش). في الحالة دي مابنمسحش حاجة،
  //    والسحابة هي اللي ترجّع البيانات للجهاز. الحذف العادي (سطر/سطرين من جدول فيه بيانات)
  //    بيتم عادي — ولو فضل سطر واحد على السحابة حذفه بيتزامن.
  function wipeGuard(what, localCount, haveCount) {
    if (Number(localCount) === 0 && Number(haveCount) > 1) {
      console.warn("sync guard: الجهاز فاضي والسحابة فيها " + haveCount + " سطر من " + what + " — الحذف موقوف");
      try { if (DATA.onWipeBlocked) DATA.onWipeBlocked(what, haveCount); } catch (e) { }
      return false;
    }
    return true;
  }
  // ⚠️ فشل المزامنة كان بيكتب في console بس → المستخدم ما يعرفش. دلوقتي يوصل لتنبيه ودّي.
  function syncFailed(what, err) {
    console.warn("sync", what, err && err.message ? err.message : err);
    try { if (DATA.onSyncError) DATA.onSyncError(what, err); } catch (e) { }
  }

  /* 🧱 بناء 423: الرفض الدائم من السيرفر (قيد نوع/صلاحية/معامل) مش بيعدّي بإعادة المحاولة.
     قبل كده الدفعة الذرّية كانت بترجع للطابور وتتعاد كل شوية للأبد ⇒ السيرفر يرفضها
     ويسجّل خطأ كل مرة، والمستخدم مش عارف حاجة. دلوقتي: الرفض الدائم بيتسجّل «مرفوض»
     بالسطر، وما بيتعادش تلقائيًا، وبيتعرض للمستخدم برسالة السيرفر نفسها. */
  var SYNC_REJECT_KEY = "mizan_sync_rejected_v1";
  function syncRejectLoad() {
    try { var o = JSON.parse(MZNS.get(SYNC_REJECT_KEY) || "{}"); return (o && typeof o === "object") ? o : {}; } catch (e) { return {}; }
  }
  function syncRejectSave(o) { try { MZNS.set(SYNC_REJECT_KEY, JSON.stringify(o || {})); } catch (e) { } }
  function syncRejectK(table, id) { return String(table) + ":" + Number(id); }
  function syncRejectMark(table, id, msg) {
    if (!table || !(Number(id) > 0)) return;
    var o = syncRejectLoad();
    o[syncRejectK(table, id)] = { t: Date.now(), msg: String(msg || "").slice(0, 300) };
    syncRejectSave(o);
  }
  function syncRejectHas(table, id) { return !!syncRejectLoad()[syncRejectK(table, id)]; }
  function syncRejectClear(table, id) {
    var o = syncRejectLoad(), k = syncRejectK(table, id);
    if (o[k]) { delete o[k]; syncRejectSave(o); }
  }
  function syncRejectClearAll() { syncRejectSave({}); }
  /* 🧱 بناء 154: العلامة الميتة (صفها اتشال أو اتصحّح) كانت بتفضل على الجهاز للأبد والشريط
     يفضل ظاهر لصاحب الشركة من غير سبب. بقت تتشال زي ميزان، وبترجّع اللي اتشال. */
  function syncRejectExists(table, id) {
    try {
      var m = META[String(table)];
      if (!m || typeof m.local !== "function") return false;
      var list = m.local() || [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && Number(list[i].id) === Number(id)) return true;
      }
      return false;
    } catch (e) { return false; }
  }
  function syncRejectPrune() {
    var o = syncRejectLoad(), gone = [];
    Object.keys(o).forEach(function (k) {
      var p = k.split(":");
      if (syncRejectExists(p[0], Number(p[1]))) return;
      gone.push({ table: p[0], id: Number(p[1]), at: (o[k] && o[k].t) || 0, msg: (o[k] && o[k].msg) || "" });
      delete o[k];
    });
    if (gone.length) syncRejectSave(o);
    return gone;
  }
  function syncRejectList() {
    var o = syncRejectLoad();
    return Object.keys(o).map(function (k) {
      var p = k.split(":");
      return { table: p[0], id: Number(p[1]), at: o[k].t, msg: o[k].msg };
    });
  }
  /* الرفض الدائم = السيرفر فهم الطلب ورفضه (قيد/نوع/صلاحية/معامل). مش بنسجّل 23505 هنا
     لأنه ليه مسار معالجة خاص (resolveBatchDupRefs) وبيرجع يتبعت بعد فكّ التكرار. */
  /* 🧱 بناء 425: الرفض الدائم كان بيتلطّخ على كل سطور الدفعة، فالسطر السليم يتلطّخ «مرفوض»
     وما بترفعش تعديلاته بعد كده أبدًا. دلوقتي بنقسّم الدفعة نصّين لحد ما نوصل للسطر اللي
     السيرفر رافضه فعلًا، ونلطّخه هو بس، وأي سطر يطلع بنشيل عنه العلامة. */
  function pushIsolateRejects(name, ids, removed, rowsOverride, fallbackMsg) {
    var list = (ids || []).map(Number).filter(function (n) { return n > 0; });
    if (!list.length) return Promise.resolve();
    function split(chunk, rem) {
      if (chunk.length === 1) {
        var e = (W.lastPushErr && W.lastPushErr[name]) || null;
        syncRejectMark(name, chunk[0], (e && (e.message || e.details)) || fallbackMsg || "");
        return Promise.resolve();
      }
      var half = Math.ceil(chunk.length / 2);
      return pushSubsetRows(name, chunk.slice(0, half), rem || [], rowsOverride).then(function (ok) {
        if (ok === true) chunk.slice(0, half).forEach(function (id) { syncRejectClear(name, id); });
        else return split(chunk.slice(0, half), rem);
      }, function () { return split(chunk.slice(0, half), rem); }).then(function () {
        return pushSubsetRows(name, chunk.slice(half), [], rowsOverride).then(function (ok) {
          if (ok === true) chunk.slice(half).forEach(function (id) { syncRejectClear(name, id); });
          else return split(chunk.slice(half), []);
        }, function () { return split(chunk.slice(half), []); });
      });
    }
    return split(list, removed);
  }

  /* 🧱 بناء 428: بصمة التفريغ القديمة مش عطل شبكة. السيرفر بيرفض الكتابة بكود
     STALE_RESET_EPOCH لما الشركة تتفضّى من عند المالك والجهاز لسه على بصمة أقدم.
     زمان الخطأ ده كان بيتعامل كمشكلة مؤقتة ⇒ إعادة محاولة لا نهائية بدون أي رسالة.
     دلوقتي: بنوقف المحاولة، وبننده على معالج التطبيق اللي بيقول للمستخدم إن الشركة
     اتفضّت وبيحدّث الحالة من السيرفر (نفس مسار applyResetEpoch). */
  function isStaleEpochReject(e) {
    if (!e) return false;
    var code = String(e.code || "");
    var msg = String(e.message || e.details || e.hint || "");
    return code === "STALE_RESET_EPOCH" || /STALE_RESET_EPOCH/i.test(msg) || /stale reset epoch/i.test(code + " " + msg);
  }

  function handleStaleEpoch(e) {
    if (W.staleEpochSeen) return;
    try { W.staleEpochSeen = true; W.staleEpoch = { at: Date.now(), message: String((e && (e.message || e.details)) || "STALE_RESET_EPOCH") }; } catch (x) { }
    try {
      if (typeof window.__mzStaleEpochHandler === "function") window.__mzStaleEpochHandler(e);
    } catch (x) { }
  }

  function isPermanentReject(e) {
    if (!e) return false;
    var code = String(e.code || "");
    var msg = String(e.message || e.details || e.hint || "");
    if (/^(23514|42501|22023|22P02|42804)$/.test(code)) return true;
    if (/لازم يكون نوعه|مكرر في نفس الشركة|permission denied for function|violates check constraint|invalid input syntax/i.test(msg)) return true;
    return false;
  }

  // 🆕 إصلاح «الوحدة فاضية في الفاتورة»: الوحدة كانت بتضيع لأن جدول products على السحابة
  // مالوش عمود unit، فـ fromCloud كانت بترجعلها "" ثابت → كل صنف بيفقد وحدته بعد أول
  // تنزيل، والفواتير الجديدة بتتسجّل بوحدة فاضية. الحلول:
  //   1) ترحيل ٣ٻ بيضيف العمود، و toCloud بيبعت unit بس لما HAS_PRODUCT_UNIT=true (فحص مرّة).
  //   2) لحد العمود يتنفّذ: fromCloud بياخد الوحدة من النسخة اللي في الذاكرة (localUnitOf)
  //      بدل ما يمسيحها — فاللي مسجّله المستخدم على الجهاز ده ما يضيعش.
  var PROBE_CACHE_KEY = "mizan_schema_probes_v1";
  var PROBE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  function probeCacheState() {
    try {
      var c = JSON.parse(MZNS.get(PROBE_CACHE_KEY) || "null");
      if (!c || typeof c !== "object" || !c.flags || typeof c.flags !== "object") return { at: Date.now(), build: String(window.MIZAN_BUILD || ""), flags: {} };
      if (String(c.build || "") !== String(window.MIZAN_BUILD || "")) return { at: Date.now(), build: String(window.MIZAN_BUILD || ""), flags: {} };
      if (!c.at || (Date.now() - Number(c.at)) > PROBE_CACHE_TTL_MS) return { at: Date.now(), build: String(window.MIZAN_BUILD || ""), flags: {} };
      return c;
    } catch (e) { return { at: Date.now(), build: String(window.MIZAN_BUILD || ""), flags: {} }; }
  }
  function probeCacheHit(name) {
    return probeCacheState().flags[name] === true;
  }
  function probeCacheSet(name, ok) {
    var c = probeCacheState();
    if (ok) c.flags[name] = true; else delete c.flags[name];
    c.at = Date.now();
    c.build = String(window.MIZAN_BUILD || "");
    try { MZNS.set(PROBE_CACHE_KEY, JSON.stringify(c)); } catch (e) { }
  }

  var HAS_PRODUCT_UNIT = false;
  function localUnitOf(localId) {
    var list = (typeof W !== "undefined" && W.products) || [];
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === String(localId)) return list[i].unit || "";
    }
    return "";
  }
  // فحص وجود العمود على السحابة: select لنفس العمود → لو مرجّعش خطأ = موجود.
  // بينادي مرة واحدة قبل loadAll عشان أول رفع للأصناف في الجلسة يعرف يبعث unit ولا لأ.
  function probeProductUnit() {
    if (probeCacheHit("productUnit")) { HAS_PRODUCT_UNIT = true; return Promise.resolve(true); }
    return Promise.resolve().then(function () {
      return DATA.client().from("products").select("unit").limit(1);
    }).then(function (r) {
      HAS_PRODUCT_UNIT = !(r && r.error);
      return HAS_PRODUCT_UNIT;
    }).catch(function () { HAS_PRODUCT_UNIT = false; return false; })
      .then(function (ok) { probeCacheSet("productUnit", ok); return ok; });
  }

  /* 🆕 بناء 179: الخانتين «آخر سعر شراء» و«متوسط سعر الشراء» (طلب المالك 17/10 عن أعمدة
     الإكسيل الثلاثة). العمودين `last_purchase_price` / `avg_purchase_price` اتعملوا على
     السحابة، والفحص ده بيأكد وجودهم قبل أول رفع عشان أي سيرفر/قاعدة مالهاش العمودين
     ما يرفضش طلب مزامنة الأصناف كله (42703) — نفس درس unit في بناء 117.
     ⚠️ الحماية التانية (والأهم لـ«بيانات رافّت ما تتمسحش»): الخانة **مترفعش خالص** لو
     قيمتها المحلية صفر. الجهاز اللي لسه على نسخة قديمة (178) مالوش الخانتين دول في
     مودهله المحلية ⇒ لو بعثنا `0` كان ممكن يكتب صفر فوق سعر حقيقي منزّل من الإكسيل.
     بمنع رفع الصفر، أي جهاز قديم بيبقى غير قادر يمسح السعر — وأقصى ما يعمله ما يغيّرش حاجة. */
  var HAS_PRODUCT_PRICES = false;
  // مثل `localUnitOf` فوق: لو السحابة مالهاش العمودين، السعر اللي في الذاكرة المحلية
  // (المحسوب من فاتورة شراء على الجهاز ده) ما يضيعش من أول تنزيل.
  function localPriceOf(localId, field) {
    var list = (typeof W !== "undefined" && W.products) || [];
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === String(localId)) return Number(list[i][field]) || 0;
    }
    return 0;
  }
  function probeProductPrices() {
    if (probeCacheHit("productPrices")) { HAS_PRODUCT_PRICES = true; return Promise.resolve(true); }
    return Promise.resolve().then(function () {
      return DATA.client().from("products").select("last_purchase_price, avg_purchase_price").limit(1);
    }).then(function (r) {
      HAS_PRODUCT_PRICES = !(r && r.error);
      return HAS_PRODUCT_PRICES;
    }).catch(function () { HAS_PRODUCT_PRICES = false; return false; })
      .then(function (ok) { probeCacheSet("productPrices", ok); return ok; });
  }
  // القيمة اللي ليها وجود فعلًا في الموديل المحلي (ولو الحقل الجديد ناقص = صفر/مش معروف).
  function priceForCloud(a, b) {
    var n = Number(a);
    if (n > 0) return n;
    n = Number(b);
    return n > 0 ? n : 0;
  }

  // 🆕 مهمة 98: جدول «الأصول الثابتة» على السحابة بيتعمل بترحيل ٣٧، والمالك هو اللي بيأمر بتنفيذه.
  // لحد ما يتنفّذ بنسجل الأصل محليًا وعلى الديسك زي ما هو عادي، بس ما نحاولش الرفع (مافيش جدول
  // يرفعوله) — عشان كل حفظ ما يطلعلوش تحذير «المزامنة وقفت» وهو مالوش سبب.
  // المهم: العلامة بتتفعّل بس لو السبب «الجدول غير موجود» فعلًا (42P01 / PGRST205).
  // أي فشل تاني (نت مثلاً) بيسيب العلامة زي ما هي فالرفع بيحاول عادي وما بيكتمش في صمت —
  // ده درس build 108: صمت فشل المزامنة ممنوع، والمسار الوحيد اللي بيتخطّى فيه الرفع سببه معروف وموثّق.
  // أول ما الترحيل يتنفّذ، الفحص بيجيب الجدول موجود فالعلامة بتتمحي والرفع بيكمل من نفس اللحظة.
  var FA_TABLE_MISSING = false;
  function isMissingTableError(err) {
    var msg = String((err && (err.message || err.code || err.details)) || err || "");
    return /42P01|PGRST205|does not exist|not found/i.test(msg);
  }
  function probeFixedAssetsTable() {
    if (!DATA.client()) return Promise.resolve(false);
    if (probeCacheHit("fixedAssets")) { FA_TABLE_MISSING = false; return Promise.resolve(true); }
    return Promise.resolve()
      .then(function () { return DATA.client().from("fixed_assets").select("id").limit(1); })
      .then(function (r) {
        if (r && r.error) { if (isMissingTableError(r.error)) FA_TABLE_MISSING = true; return false; }
        FA_TABLE_MISSING = false; return true;
      })
      .catch(function (e) { if (isMissingTableError(e)) FA_TABLE_MISSING = true; return false; })
      .then(function (ok) { probeCacheSet("fixedAssets", ok); return ok; });
  }

  // 🧾 بناء 176: ورديات الكاشير — نفس منطق «الأصول الثابتة»: الجدول بيتعمل بترحيل ٥٤،
  // ولحد ما يتنفّذ (بأمر المالك) الوردية بتتسجّل محليًا + على الديسك وما نحاولش رفعها
  // (مافيش جدول) عشان كل حفظ وردية ما يطلعلوش تحذير «المزامنة وقفت» بلا سبب.
  // أول ما الترحيل يتنفّذ الفحص بيرجّع الجدول موجود فالعلامة بتتمحي والرفع يكمّل.
  var CS_TABLE_MISSING = false;
  function probeCashierShiftsTable() {
    if (!DATA.client()) return Promise.resolve(false);
    if (probeCacheHit("cashierShifts")) { CS_TABLE_MISSING = false; return Promise.resolve(true); }
    return Promise.resolve()
      .then(function () { return DATA.client().from("cashier_shifts").select("id").limit(1); })
      .then(function (r) {
        if (r && r.error) { if (isMissingTableError(r.error)) CS_TABLE_MISSING = true; return false; }
        CS_TABLE_MISSING = false; return true;
      })
      .catch(function (e) { if (isMissingTableError(e)) CS_TABLE_MISSING = true; return false; })
      .then(function (ok) { probeCacheSet("cashierShifts", ok); return ok; });
  }

  // 🚚 بناء 178: رحلات سيارات المناديب — نفس منطق ورديات الكاشير: الجدول بيتعمل بترحيل ٥٥،
  // ولحد ما يتنفّذ (بأمر المالك) الرحلات بتتسجّل محليًا + على الديسك وما نحاولش رفعها
  // (مافيش جدول) عشان كل تحميل/بيع/تصفية ما يطلعلوش تحذير «المزامنة وقفت» بلا سبب.
  var CT_TABLE_MISSING = false;
  function probeCarTripsTable() {
    if (!DATA.client()) return Promise.resolve(false);
    if (probeCacheHit("carTrips")) { CT_TABLE_MISSING = false; return Promise.resolve(true); }
    return Promise.resolve()
      .then(function () { return DATA.client().from("car_trips").select("id").limit(1); })
      .then(function (r) {
        if (r && r.error) { if (isMissingTableError(r.error)) CT_TABLE_MISSING = true; return false; }
        CT_TABLE_MISSING = false; return true;
      })
      .catch(function (e) { if (isMissingTableError(e)) CT_TABLE_MISSING = true; return false; })
      .then(function (ok) { probeCacheSet("carTrips", ok); return ok; });
  }

  // 🧾 بناء 190: الشيكات (ترحيل ٦٢) — نفس نمط car_trips: الجدول بيتعمل بترحيل ٦٢، ولحد ما
  // يتنفّذ (بأمر المالك) الشيكات بتتسجّل محليًا + على الديسك وما نحاولش رفعها (مافيش جدول)
  // عشان كل تحصيل/ارتجاع ما يطلعلوش تحذير «المزامنة وقفت» بلا سبب.
  // 🧱 بناء 248: «جاهزة» = الجدول موجود ومتقرى فعلًا من السحابة. بنحتفظ بالعلامة على حدة
  // لأن data.js بيقرأ checks كجدول اختياري (OPTIONAL_EAGER): زعلة عابرة بتترجّع «فاضية»
  // بلا فرق عن «مالوش شيكات» — فهي أصدق إشارة عندنا إن الصفوف دي وصلت فعلًا.
  var CH_TABLE_MISSING = false;
  var CH_TABLE_READY = false;
  function probeChecksTable() {
    if (!DATA.client()) return Promise.resolve(false);
    if (probeCacheHit("checks")) { CH_TABLE_MISSING = false; CH_TABLE_READY = true; return Promise.resolve(true); }
    return Promise.resolve()
      .then(function () { return DATA.client().from("checks").select("id").limit(1); })
      .then(function (r) {
        if (r && r.error) { if (isMissingTableError(r.error)) CH_TABLE_MISSING = true; return false; }
        CH_TABLE_MISSING = false; return true;
      })
      .catch(function (e) { if (isMissingTableError(e)) CH_TABLE_MISSING = true; return false; })
      .then(function (ok) { CH_TABLE_READY = ok === true; probeCacheSet("checks", ok); return ok; });
  }

  // 🆕 بناء 184: خانتا وسم السند (ref_type/ref_id) على جدول vouchers — ترحيل ٥٦ بيضيفهم،
  // وtoCloud بيبعتهما بس لما HAS_VOUCHER_REFS=true (فحص مرّة قبل أول رفع سندات).
  // قبل الترحيل: منبعتهمش خالص وإلا PostgREST يرفض الصف كله (عمود غير موجود/42703) فتوقف
  // مزامنة كل السندات بلا سبب — نفس درس عمود unit (بناء ١١٧) وسعرَي الأصناف (بناء ١٧٩).
  // أول ما الترحيل يتنفّذ، الفحص ينجح والوسم يبدأ يترفع تلقائيًا من نفس اللحظة.
  var HAS_VOUCHER_REFS = false;
  function probeVoucherRefs() {
    if (!DATA.client()) return Promise.resolve(false);
    if (probeCacheHit("voucherRefs")) { HAS_VOUCHER_REFS = true; return Promise.resolve(true); }
    return Promise.resolve()
      .then(function () { return DATA.client().from("vouchers").select("ref_type, ref_id").limit(1); })
      .then(function (r) {
        HAS_VOUCHER_REFS = !(r && r.error);
        return HAS_VOUCHER_REFS;
      })
      .catch(function () { HAS_VOUCHER_REFS = false; return false; })
      .then(function (ok) { probeCacheSet("voucherRefs", ok); return ok; });
  }

  // 🆕 بناء 199 (بند #15 — الخيار ب): «مصدر السداد» على حركات العملاء/الموردين
  // (treasury_id/treasury_name/payment_method) — ترحيل ٦٣ بيضيفهم، وtoCloud بيبعتهما
  // **بس** لما HAS_TX_RECEIPT=true. قبل الترحيل منبعتهمش خالص وإلا PostgREST يرفض الصف
  // كله (42703) فتوقف مزامنة الحركات كلها — نفس درس وسم السند (١٨٤) وعمود unit (١١٧).
  var HAS_TX_RECEIPT = false;
  function probePartyTxReceipt() {
    if (!DATA.client()) return Promise.resolve(false);
    if (probeCacheHit("partyTxReceipt")) { HAS_TX_RECEIPT = true; return Promise.resolve(true); }
    return Promise.resolve()
      .then(function () { return DATA.client().from("customer_txs").select("treasury_id, treasury_name, payment_method").limit(1); })
      .then(function (r) { HAS_TX_RECEIPT = !(r && r.error); return HAS_TX_RECEIPT; })
      .catch(function () { HAS_TX_RECEIPT = false; return false; })
      .then(function (ok) { probeCacheSet("partyTxReceipt", ok); return ok; });
  }
  // تعبئة أعمدة مصدر السداد على صف حركة طرف (بتُنادى جوّه toCloud بشرط HAS_TX_RECEIPT)
  function partyRecvCols(r) {
    return {
      treasury_id: (r.treasuryId == null || r.treasuryId === "") ? null : String(r.treasuryId),
      treasury_name: r.treasuryName || "",
      payment_method: r.paymentMethod || ""
    };
  }
  // قراءة أعمدة مصدر السداد من صف سحابي — **ما بتمسحش قيمة محلية أبدًا**:
  // بتكتب بس لو السحابة رجّعت قيمة فعلية (قبل الترحيل الأعمدة مش موجودة ⇒ undefined ⇒
  // القيمة المحلية تفضل زي ما هي). كده أول تنزيل على جهاز جديد ياخد مصدر السداد الصح،
  // وقبل الترحيل مايحصلش أي فقدان لبيانات محلية.
  function partyRecvOut(r, row) {
    if (r.treasury_id != null && r.treasury_id !== "") row.treasuryId = Number(r.treasury_id);
    if (r.treasury_name) row.treasuryName = r.treasury_name;
    if (r.payment_method) row.paymentMethod = r.payment_method;
    return row;
  }

  // 🆕 بناء 204 (بند المراجعة #2): «المدفوع/الآجل/سطور السداد» على فواتير البيع والشراء
  // (paid_amount/due_amount/payments) — ترقية ٦٥. منبعتهمش ولا نقراهم قبل الترحيل،
  // وإلا PostgREST يرفض الصف كله (42703) فتتوقف مزامنة الفواتير — نفس درس ٦٣/١٨٤.
  var HAS_INV_PAID = false;
  function probeInvPaid() {
    if (!DATA.client()) return Promise.resolve(false);
    if (probeCacheHit("invPaid")) { HAS_INV_PAID = true; return Promise.resolve(true); }
    return Promise.resolve()
      .then(function () { return DATA.client().from("sales").select("paid_amount, due_amount, payments").limit(1); })
      .then(function (r) { HAS_INV_PAID = !(r && r.error); return HAS_INV_PAID; })
      .catch(function () { HAS_INV_PAID = false; return false; })
      .then(function (ok) { probeCacheSet("invPaid", ok); return ok; });
  }
  // 🆕 تكلفة سطر البيع (sale_items.cost_total): عشان مرتجع البيع يعكس التكلفة صح من أي جهاز.
  // منبعتهاش ولا نقراها قبل ما العمود يتعمل (وإلا PostgREST يرفض الصف كله 42703) — نفس درس HAS_INV_PAID.
  var HAS_COST_TOTAL = false;
  function probeCostTotal() {
    if (!DATA.client()) return Promise.resolve(false);
    if (probeCacheHit("costTotal")) { HAS_COST_TOTAL = true; return Promise.resolve(true); }
    return Promise.resolve()
      .then(function () { return DATA.client().from("sale_items").select("cost_total").limit(1); })
      .then(function (r) { HAS_COST_TOTAL = !(r && r.error); return HAS_COST_TOTAL; })
      .catch(function () { HAS_COST_TOTAL = false; return false; })
      .then(function (ok) { probeCacheSet("costTotal", ok); return ok; });
  }
  // تعبئة أعمدة المدفوع/الآجل/السطور على صف فاتورة (بتُنادى جوّه toCloud بشرط HAS_INV_PAID)
  function invPaidCols(r) {
    var pays = Array.isArray(r.payments)
      ? r.payments.filter(function (p) { return p && Number(p.amount) > 0; })
      : [];
    return {
      paid_amount: Number(r.paidAmount != null ? r.paidAmount : 0) || 0,
      due_amount: Number(r.dueAmount != null ? r.dueAmount : 0) || 0,
      payments: pays
    };
  }
  // قراءة أعمدة المدفوع/الآجل/السطور من صف سحابي — بتكتب بس لو العمود رجع فعلًا
  // (قبل الترحيل مش موجود ⇒ undefined ⇒ القيمة المحليّة تفضل زي ما هي · صفر فقدان)
  function invPaidOut(r, row) {
    if (r.paid_amount != null) row.paidAmount = Number(r.paid_amount);
    if (r.due_amount != null) row.dueAmount = Number(r.due_amount);
    if (Array.isArray(r.payments)) row.payments = r.payments.map(function (p) { return p || {}; });
    return row;
  }

  // خريطة تحويل (محلي → سماوي / سماوي → محلي)
  var META = {
    customers: {
      local: function () { return W.customers; },
      toCloud: function (r) {
        return { id: detUuid("customers", r.id), org_id: DATA.orgId(), local_id: r.id,
          code: r.code, name_ar: r.nameAr, name_en: r.nameEn || "", phone: r.phone || "",
          address: r.address || "", opening_balance: r.openingBalance || 0,
          credit_limit: r.creditLimit || 0, is_active: r.isActive !== false, deleted: false };
      },
      fromCloud: function (r) {
        return { id: r.local_id, code: r.code, nameAr: r.name_ar, nameEn: r.name_en || "",
          phone: r.phone || "", secondaryPhone: "", walletPhone: "", address: r.address || "",
          notes: "", openingBalance: Number(r.opening_balance || 0),
          currentBalance: Number(r.opening_balance || 0), creditLimit: Number(r.credit_limit || 0),
          isActive: r.is_active !== false, protected: false };
      }
    },
    suppliers: {
      local: function () { return W.suppliers; },
      toCloud: function (r) {
        return { id: detUuid("suppliers", r.id), org_id: DATA.orgId(), local_id: r.id,
          code: r.code, name_ar: r.nameAr, phone: r.phone || "", address: r.address || "",
          opening_balance: r.openingBalance || 0, current_balance: r.currentBalance || 0,
          is_active: r.isActive !== false, deleted: false };
      },
      fromCloud: function (r) {
        return { id: r.local_id, code: r.code, nameAr: r.name_ar, phone: r.phone || "",
          walletPhone: "", address: r.address || "", notes: "", openingBalance: Number(r.opening_balance || 0),
          currentBalance: Number(r.current_balance || 0),
          isActive: r.is_active !== false, protected: false };
      }
    },
    products: {
      local: function () { return W.products; },
      toCloud: function (r) {
        var row = { id: detUuid("products", r.id), org_id: DATA.orgId(), local_id: r.id,
          code: r.code, barcode: r.barcode || "", name_ar: r.nameAr, name_en: r.nameEn || "",
          category: r.category || "عام", purchase_price: r.purchasePrice || 0,
          sale_price: r.salePrice || 0, stock_qty: r.qty || 0, min_stock: r.reorder || 0,
          stock: r.stock || {}, is_active: r.isActive !== false };
        // 🆕 إصلاح «الوحدة فاضية في الفاتورة»: عمود unit بيترفع للسحابة (ترحيل ٣٩) —
        // بس بعد ما نتأكد إن العمود موجود فعلًا، لأن رفع عمود غير معروف بيرفض طلب
        // المزامنة كله (42703) ويوقف رفع الأصناف. الفحص بيجري مرة واحدة جوه loadAll.
        if (HAS_PRODUCT_UNIT) row.unit = r.unit || "";
        // 🆕 بناء 179: العمودين الجدد بترفع **بس** لو موجودين على السحابة **وبس** لو ليها
        // قيمة فعلية — صفر مش بيرفع خالص (جهاز على نسخة قديمة مايمسحش سعرًا منزّلًا من الإكسيل).
        if (HAS_PRODUCT_PRICES) {
          var lp = priceForCloud(r.lastPurchasePrice, r.purchasePrice);
          var ap = priceForCloud(r.avgPurchasePrice, priceForCloud(r.weightedAvgCost, lp));
          if (lp > 0) row.last_purchase_price = lp;
          if (ap > 0) row.avg_purchase_price = ap;
        }
        return row;
      },
      fromCloud: function (r) {
        var stock = r.stock; // jsonb -> object {warehouse: qty}
        // {} من بيانات الاستيراد مع stock_qty موجود = نسخة قديمة بلا توزيع على المستودعات.
        // لو ما عملناش fallback هنا كل الأصناف تظهر برصيد صفر في شاشة البيع.
        var distributed = stock && typeof stock === "object" && !Array.isArray(stock) &&
          Object.keys(stock).some(function (k) { return Number(stock[k]) > 0; });
        if (!distributed) {
          stock = {};
          if (Number(r.stock_qty || 0) > 0) stock["المخزن الرئيسي"] = Number(r.stock_qty || 0);
        }
        return { id: r.local_id, code: r.code, barcode: r.barcode || "", nameAr: r.name_ar,
          nameEn: r.name_en || "", category: r.category || "عام",
          // 🆕 الوحدة: من العمود السحابي إن وجد، وإلا من النسخة المحلية الموجودة في الذاكرة
          // (كانت بتتكتب "" ثابت → كل صنف بيفقد وحدته بعد أي تحميل من السحابة والفاتورة تطلع فاضية)
          unit: String(r.unit || localUnitOf(r.local_id) || ""),
          defaultWarehouse: "المخزن الرئيسي", purchasePrice: Number(r.purchase_price || 0),
          // 🆕 بناء 179: الخانتين بترجعوا من العمودين الجدد، ولو السحابة مالهاش العمودين
          // (سيرفر قديم / ترحيل ما اتنفّذش) بترجع لسعر الشراء القديم ⇒ مافيش صنف يطلع فاضي.
          // ⚠️ كان `weightedAvgCost: Number(r.purchase_price||0)` دايمًا — ده اللي كان بيمنع
          // المتوسط الحقيقي (المتوسط اللي من الإكسيل / المحسوب من الفواتير) إنه يوصل للشاشة.
          // 🆕 ترتيب مطابق لـ `lastPriceOf`/`avgPriceOf` في app.js: نزّل العمود السحابي،
          // وبعده القيمة المحلية المحسوبة، وآخر حاجة سعر الشراء القديم — ما يجيش
          // `purchase_price` قبل المتوسط المحلي ويطمسه (كان بيحصل بعد أي تحميل سحابي).
          lastPurchasePrice: priceForCloud(priceForCloud(r.last_purchase_price,
            localPriceOf(r.local_id, "lastPurchasePrice")), priceForCloud(r.purchase_price,
            localPriceOf(r.local_id, "purchasePrice"))),
          avgPurchasePrice: priceForCloud(priceForCloud(r.avg_purchase_price,
            localPriceOf(r.local_id, "avgPurchasePrice")), priceForCloud(
            localPriceOf(r.local_id, "weightedAvgCost"), priceForCloud(r.purchase_price,
            localPriceOf(r.local_id, "purchasePrice")))),
          weightedAvgCost: priceForCloud(priceForCloud(r.avg_purchase_price,
            localPriceOf(r.local_id, "weightedAvgCost")), priceForCloud(
            localPriceOf(r.local_id, "avgPurchasePrice"), priceForCloud(r.purchase_price,
            localPriceOf(r.local_id, "purchasePrice")))),
          salePrice: Number(r.sale_price || 0),
          discountPercent: 0, discountStart: "", discountEnd: "",
          stock: stock, qty: Number(r.stock_qty || 0), reorder: Number(r.min_stock || 0),
          isActive: r.is_active !== false };
      }
    },
    treasury: {
      local: function () { return W.treasury; },
      toCloud: function (r) {
        // 🛡 بناء 119: الرصيد الافتتاحي مش بيمشي مع الرفع الجماعي.
        // الرفع الجماعي بيبعت الجدول كامل من لقطة الجهاز، فأي جهاز تاني لسه
        // ماسك قيمة قديم كان بيرجع يكتبها فوق تعديل المستخدم (شكوى المالك:
        // يخلي البنك صفر → «تم الحفظ» → يرجع 50,000). الرصيد الافتتاحي بيتكتب
        // دلوقتي بأمر مباشر لسطره هو فقط في setTreasuryOpening.
        /* 🧱 بناء 434: الهوية السحابية بتيجي من السطر نفسه لو معروفة (__cloudId)، وإلا من
           idMap، وأخيرًا الرقم الحتمي. قبل كده الكتابة كانت بتحسب رقم حتمي مختلف عن الـ uuid
           المخزّن (سطور قديمة اتولدت بأرقام عشوائية) ⇒ upsert بيعمل **سطر مكرر** بنفس
           local_id، والقراءة بعدها تقرا السطر القديم وتقول «ما اتحفظش». */
        var knownTid = (r && r.__cloudId) ||
          (W.idMap && W.idMap.treasury && W.idMap.treasury[Number(r.id)]) ||
          detUuid("treasury", r.id);
        var out = { id: knownTid, org_id: DATA.orgId(), local_id: r.id,
          name: r.name, type: r.type || "cash", account_no: r.accountNo || "",
          balance: r.balance || 0,
          is_active: r.isActive !== false };
        /* 🧱 بناء 432: الرصيد الافتتاحي بيمشي مع المزامنة **بس** لما يكون الطلب طلب تعديل
           رصيد افتتاحي صريح (setTreasuryOpening). الرفع الجماعي العادي ما بيبعتش العمود
           خالص، والسيرفر بيسيبه زي ما هو (case-when في mizan_sync_batch) — فمافيش جهاز
           قديم يقدر يكتب فوق رصيد افتتاحي متسجّل. */
        if (r && r.__openingSync) out.opening_balance = Math.round((Number(r.openingBalance) || 0) * 100) / 100;
        return out;
      },
      fromCloud: function (r) {
        // ترحيل ٣٤: السطر اللي فقد local_id على السحابة يسترجعه من الـ uuid بدل ما يتشال
        // من القائمة ويعاد ترقيمه من جديد في كل تحميل (ده كان بيولّد التكرار).
        var lid = (r.local_id != null) ? Number(r.local_id) : localIdFromUuid("treasury", r.id);
        var op = Number(r.opening_balance || 0);
        var curBal = Number(r.balance || 0);
        return { id: lid, name: r.name, type: r.type || "cash", accountNo: r.account_no || "",
          openingBalance: op, balance: curBal,
          isActive: r.is_active !== false };
      }
    },
    // 🆕 مهمة 98: الأصول الثابتة — نفس نمط الهوية (detUuid + local_id) من ترحيل ٣٧
    fixed_assets: {
      local: function () { return W.fixed_assets || []; },
      toCloud: function (r) {
        return { id: detUuid("fixed_assets", r.id), org_id: DATA.orgId(), local_id: r.id,
          name_ar: r.nameAr || "", asset_class: r.assetClass === "intangible" ? "intangible" : "noncurrent",
          category: r.category || "أخرى", purchase_date: r.purchaseDate || null,
          cost: Number(r.cost || 0), accum_dep: Number(r.accumDep || 0),
          notes: r.notes || "", is_active: r.isActive !== false, deleted: false };
      },
      fromCloud: function (r) {
        var lid = (r.local_id != null) ? Number(r.local_id) : localIdFromUuid("fixed_assets", r.id);
        return { id: lid, nameAr: r.name_ar || "",
          assetClass: r.asset_class === "intangible" ? "intangible" : "noncurrent",
          category: r.category || "أخرى", purchaseDate: String(r.purchase_date || "").slice(0, 10),
          cost: Number(r.cost || 0), accumDep: Number(r.accum_dep || 0),
          notes: r.notes || "", isActive: r.is_active !== false };
      }
    },
    // 🧾 بناء 176: ورديات الكاشير — نفس نمط الهوية (detUuid + local_id) من ترحيل ٥٤.
    // كل وردية = جلسة استعمال صندوق (خزينة) برقاقة افتتاحية تُقفل بأمر ثم تُسوّى.
    cashier_shifts: {
      local: function () { return W.cashier_shifts || []; },
      toCloud: function (r) {
        return { id: detUuid("cashier_shifts", r.id), org_id: DATA.orgId(), local_id: r.id,
          cashier_id: String(r.cashierId || ""), cashier_name: r.cashierName || "",
          cashier_key: r.cashierKey || "",
          treasury_id: (r.treasuryId != null ? Number(r.treasuryId) : null),
          treasury_name: r.treasuryName || "",
          opened_at: r.openedAt || "", opening_float: Number(r.openingFloat || 0),
          status: r.status || "open",
          closed_at: r.closedAt || null, closed_by: r.closedBy || null,
          expected_cash: (r.expectedCash != null ? Number(r.expectedCash) : null),
          counted_cash: (r.countedCash != null ? Number(r.countedCash) : null),
          difference: (r.difference != null ? Number(r.difference) : null),
          denoms: r.denoms || null, notes: r.notes || "",
          settled_at: r.settledAt || null, settled_by: r.settledBy || null,
          main_treasury_id: (r.mainTreasuryId != null ? Number(r.mainTreasuryId) : null),
          settled_amount: (r.settledAmount != null ? Number(r.settledAmount) : null),
          breakdown: r.breakdown || null, deleted: false };
      },
      fromCloud: function (r) {
        var lid = (r.local_id != null) ? Number(r.local_id) : localIdFromUuid("cashier_shifts", r.id);
        return { id: lid,
          cashierId: r.cashier_id || "", cashierName: r.cashier_name || "",
          cashierKey: r.cashier_key || "",
          treasuryId: (r.treasury_id != null ? Number(r.treasury_id) : null),
          treasuryName: r.treasury_name || "",
          openedAt: r.opened_at || "", openingFloat: Number(r.opening_float || 0),
          status: r.status || "open",
          closedAt: r.closed_at || null, closedBy: r.closed_by || null,
          expectedCash: (r.expected_cash != null ? Number(r.expected_cash) : null),
          countedCash: (r.counted_cash != null ? Number(r.counted_cash) : null),
          difference: (r.difference != null ? Number(r.difference) : null),
          denoms: r.denoms || null, notes: r.notes || "",
          settledAt: r.settled_at || null, settledBy: r.settled_by || null,
          mainTreasuryId: (r.main_treasury_id != null ? Number(r.main_treasury_id) : null),
          settledAmount: (r.settled_amount != null ? Number(r.settled_amount) : null),
          breakdown: r.breakdown || null };
      }
    },
    // 🚚 بناء 178: رحلات سيارات المناديب (ترحيل ٥٥). كل رحلة = تحميل سيارة يوم + بيع + مصروفات + تصفية.
    car_trips: {
      local: function () { return W.car_trips || []; },
      toCloud: function (r) {
        return { id: detUuid("car_trips", r.id), org_id: DATA.orgId(), local_id: r.id,
          car_name: r.carName || "", rep_name: r.repName || "", rep_user: r.repUser || "",
          rep_full: r.repFull || "",
          trip_date: r.date || "", status: r.status || "open",
          loaded: r.loaded || [], expenses: r.expenses || [],
          load_warehouse: r.loadWarehouse || "",
          opened_at: r.openedAt || "", opened_by: r.openedBy || "",
          settled_at: r.settledAt || null, settled_by: r.settledBy || null,
          counted_cash: (r.countedCash != null ? Number(r.countedCash) : null),
          expected_cash: (r.expectedCash != null ? Number(r.expectedCash) : null),
          // 🆕 بناء 262: العمود السحابي اسمه `difference` والحقل المحلي `diff` —
          // قبل كده كان `r.difference` (مش موجود محليًا) ⇒ فرق التصفية كان بيضيع في الرفع.
          difference: (r.diff != null ? Number(r.diff) : (r.difference != null ? Number(r.difference) : null)),
          odo_start: (r.odoStart != null ? Number(r.odoStart) : null),
          odo_end: (r.odoEnd != null ? Number(r.odoEnd) : null),
          km: (r.km != null ? Number(r.km) : null),
          treasury_id: (r.treasuryId != null ? Number(r.treasuryId) : null),
          settle_warehouse: r.settleWarehouse || "",
          notes: r.notes || "", deleted: false };
      },
      fromCloud: function (r) {
        var lid = (r.local_id != null) ? Number(r.local_id) : localIdFromUuid("car_trips", r.id);
        return { id: lid,
          carName: r.car_name || "", repName: r.rep_name || "", repUser: r.rep_user || "",
          repFull: r.rep_full || "",
          date: r.trip_date || "", status: r.status || "open",
          loaded: r.loaded || [], expenses: r.expenses || [],
          loadWarehouse: r.load_warehouse || "",
          openedAt: r.opened_at || "", openedBy: r.opened_by || "",
          settledAt: r.settled_at || null, settledBy: r.settled_by || null,
          countedCash: (r.counted_cash != null ? Number(r.counted_cash) : null),
          expectedCash: (r.expected_cash != null ? Number(r.expected_cash) : null),
          difference: (r.difference != null ? Number(r.difference) : null),
          diff: (r.difference != null ? Number(r.difference) : null),
          // 🆕 بناء 262: العدّاد والمسافة (ترقية ٦٣)
          odoStart: (r.odo_start != null ? Number(r.odo_start) : null),
          odoEnd: (r.odo_end != null ? Number(r.odo_end) : null),
          km: (r.km != null ? Number(r.km) : null),
          treasuryId: (r.treasury_id != null ? Number(r.treasury_id) : null),
          settleWarehouse: r.settle_warehouse || "",
          notes: r.notes || "" };
      }
    },
    // 🧾 بناء 190: الشيكات (ترحيل ٦٢). كل شيك = ورقة قبض بتاريخ استحقاق وحالة.
    checks: {
      local: function () { return W.checks || []; },
      toCloud: function (r) {
        return { id: detUuid("checks", r.id), org_id: DATA.orgId(), local_id: r.id,
          direction: r.direction || "in", party_kind: r.partyKind || "customer",
          customer_id: (r.customerId != null ? String(r.customerId) : null),
          customer_name: r.customerName || "", bank_name: r.bankName || "",
          check_no: r.checkNo || "", due_date: r.dueDate || null,
          amount: Number(r.amount) || 0, status: r.status || "pending",
          treasury_id: (r.treasuryId != null ? String(r.treasuryId) : null),
          collected_at: r.collectedAt || null, notes: r.notes || "",
          ref_type: r.refType || "", ref_id: r.refId || "", deleted: false };
      },
      fromCloud: function (r) {
        var lid = (r.local_id != null) ? Number(r.local_id) : localIdFromUuid("checks", r.id);
        return { id: lid,
          direction: r.direction || "in", partyKind: r.party_kind || "customer",
          customerId: (r.customer_id != null ? r.customer_id : null),
          customerName: r.customer_name || "", bankName: r.bank_name || "",
          checkNo: r.check_no || "", dueDate: r.due_date || "",
          amount: Number(r.amount) || 0, status: r.status || "pending",
          treasuryId: (r.treasury_id != null ? r.treasury_id : null),
          collectedAt: r.collected_at || null, notes: r.notes || "",
          refType: r.ref_type || "", refId: r.ref_id || "" };
      }
    },
    accounts: {
      local: function () { return W.accounts; },
      toCloud: function (r) {
        var ob = Number(r.openingBalance || 0);
        return { id: detUuid("accounts", r.id), org_id: DATA.orgId(), local_id: r.id,
          code: r.code, name_ar: r.nameAr, type: r.type, parent_id: r.parentId || 0,
          opening_debit: ob < 0 ? 0 : ob, opening_credit: ob < 0 ? -ob : 0,
          balance: r.balance || 0, is_active: r.isActive !== false };
      },
      fromCloud: function (r) {
        return { id: r.local_id, code: r.code, nameAr: r.name_ar, type: r.type,
          parentId: Number(r.parent_id || 0),
          openingBalance: Number(r.opening_debit || 0) - Number(r.opening_credit || 0),
          balance: Number(r.balance || 0), isActive: r.is_active !== false };
      }
    },
    sales: {
      local: function () { return W.sales; },
      toCloud: function (r) {
        var row = {
          id: detUuid("sales", r.id),
          org_id: DATA.orgId(),
          local_id: r.id,
          invoice_no: r.invoiceNumber || r.invoiceNo || String(r.id),
          doc_date: docDate(r),
          customer: r.customerName || r.customer || "",
          customer_id: localIdStr(r.customerId),
          payment_method: r.paymentMethod || "",
          treasury_id: (r.treasuryId != null ? String(r.treasuryId) : ""),
          store: r.warehouse || r.store || "",
          notes: r.notes || "",
          discount: r.discountAmount || r.discount || 0,
          tax: r.taxAmount || r.tax || 0,
          grand_total: r.grandTotal || 0
        };
        /* 🚚 بناء 273 (بلاغ المالك: «بيع المندوب مش بيتسجّل في شاشة المناديب — لا خصم من
           حمولة السيارة ولا زيادة نقدية»): جدول `sales` على السحابة مالوش أعمدة is_van/
           van_trip_id، فكل فاتورة سيارة كانت ترجع من السحابة كفاتورة عادية ⇒ الحمولة
           والمبيعات النقدية بيرجعوا صفر على أي جهاز تاني/بعد إعادة تحميل.
           الحل بلا أي تغيير في قاعدة البيانات: بصمة مخفية في `notes` بتتحفظ وتُقرأ. */
        var _vn = String(r.notes || "");
        if (r.isVan && r.vanTripId != null && !/\[\[VAN\|/.test(_vn)) {
          _vn = (_vn ? _vn + " " : "") + "[[VAN|trip=" + Number(r.vanTripId) +
            "|rep=" + encodeURIComponent(r.repName || "") + "|acc=" + Number(r.vanRepAccountId || 0) + "]]";
        }
        row.notes = _vn;
        if (HAS_INV_PAID) { var _p1 = invPaidCols(r); row.paid_amount = _p1.paid_amount; row.due_amount = _p1.due_amount; row.payments = _p1.payments; }
        return row;
      },
      fromCloud: function (r) {
        /* 🚚 بناء 273: استرجاع هوية فاتورة السيارة من البصمة المخفية (انظر toCloud). */
        var _vm = String(r.notes || "").match(/\[\[VAN\|trip=(\d+)\|rep=([^|\]]*)\|acc=(\d+)\]\]/);
        var _vrep = "";
        try { _vrep = _vm ? decodeURIComponent(_vm[2]) : ""; } catch (e) { _vrep = ""; }
        return invPaidOut(r, {
          id: r.local_id,
          invoiceNo: r.invoice_no,
          invoiceNumber: r.invoice_no,
          date: cleanDate(r.doc_date),
          invoiceDate: cleanDate(r.doc_date),
          customer: r.customer || "",
          customerName: r.customer || "",
          customerId: localIdNum(r.customer_id),
          paymentMethod: r.payment_method || "",
          treasuryId: (r.treasury_id && !Number.isNaN(Number(r.treasury_id))) ? Number(r.treasury_id) : (r.treasury_id || null),
          store: r.store || "",
          warehouse: r.store || "",
          notes: r.notes || "",
          discount: Number(r.discount || 0),
          discountAmount: Number(r.discount || 0),
          tax: Number(r.tax || 0),
          taxAmount: Number(r.tax || 0),
          grandTotal: Number(r.grand_total || 0),
          subTotal: Number(r.grand_total || 0) + Number(r.discount || 0) - Number(r.tax || 0),
          status: "posted",
          isVan: !!_vm,
          vanTripId: _vm ? Number(_vm[1]) : undefined,
          repName: _vrep,
          vanRepAccountId: _vm ? Number(_vm[3]) : undefined,
          items: []
        });
      },
      itemsTable: "sale_items",
      itemFromCloud: function (r) {
        return {
          id: decodeItemLocalId(r.local_id),
          productId: r.product_id || "",
          nameAr: r.product_name || "",
          code: r.code || "",
          unit: r.unit || "",
          qty: Number(r.qty || 0),
          price: Number(r.price || 0),
          discount: Number(r.discount || 0),
          tax: Number(r.tax || 0),
          total: Number(r.total || 0),
          costTotal: (r.cost_total != null && r.cost_total !== "") ? Number(r.cost_total) : undefined
        };
      },
      itemToCloud: function (sale) {
        return (sale.items || []).map(function (it, idx) {
          var itemId = it.id || (idx + 1);
          var uniqueLocalId = Number(sale.id) * 1000 + Number(itemId);
          var _row = {
            id: detUuid("sale_items", uniqueLocalId),
            org_id: DATA.orgId(),
            local_id: uniqueLocalId,
            sale_id: detUuid("sales", sale.id),
            product_id: (it.productId || "").toString(),
            product_name: it.nameAr || "",
            unit: it.unit || "",
            code: it.code || "",
            discount: Number(it.discount || 0),
            tax: Number(it.tax || 0),
            qty: Number(it.qty || 0),
            price: Number(it.price || 0),
            total: Number(it.total || 0)
          };
          // التكلفة بتتبعت بس لو معروفة (مش undefined/null) والعمود موجود: الجهاز اللي ما عندوش التكلفة ما يمسحش اللي على السيرفر
          if (HAS_COST_TOTAL && it.costTotal != null && isFinite(Number(it.costTotal))) _row.cost_total = Number(it.costTotal);
          return _row;
        });
      }
    },
    purchases: {
      local: function () { return W.purchases; },
      toCloud: function (r) {
        var row = {
          id: detUuid("purchases", r.id),
          org_id: DATA.orgId(),
          local_id: r.id,
          invoice_no: r.invoiceNumber || r.invoiceNo || String(r.id),
          doc_date: docDate(r),
          supplier: r.supplierName || r.supplier || "",
          supplier_id: localIdStr(r.supplierId),
          payment_method: r.paymentMethod || "",
          treasury_id: (r.treasuryId != null ? String(r.treasuryId) : ""),
          store: r.warehouse || r.store || "",
          notes: r.notes || "",
          discount: r.discountAmount || r.discount || 0,
          tax: r.taxAmount || r.tax || 0,
          grand_total: r.grandTotal || 0
        };
        if (HAS_INV_PAID) { var _p2 = invPaidCols(r); row.paid_amount = _p2.paid_amount; row.due_amount = _p2.due_amount; row.payments = _p2.payments; }
        return row;
      },
      fromCloud: function (r) {
        return invPaidOut(r, {
          id: r.local_id,
          invoiceNo: r.invoice_no,
          invoiceNumber: r.invoice_no,
          date: cleanDate(r.doc_date),
          invoiceDate: cleanDate(r.doc_date),
          supplier: r.supplier || "",
          supplierName: r.supplier || "",
          supplierId: localIdNum(r.supplier_id),
          paymentMethod: r.payment_method || "",
          treasuryId: (r.treasury_id && !Number.isNaN(Number(r.treasury_id))) ? Number(r.treasury_id) : (r.treasury_id || null),
          store: r.store || "",
          warehouse: r.store || "",
          notes: r.notes || "",
          discount: Number(r.discount || 0),
          discountAmount: Number(r.discount || 0),
          tax: Number(r.tax || 0),
          taxAmount: Number(r.tax || 0),
          grandTotal: Number(r.grand_total || 0),
          subTotal: Number(r.grand_total || 0) + Number(r.discount || 0) - Number(r.tax || 0),
          status: "posted",
          items: []
        });
      },
      itemsTable: "purchase_items",
      itemFromCloud: function (r) {
        return {
          id: decodeItemLocalId(r.local_id),
          productId: r.product_id || "",
          nameAr: r.product_name || "",
          code: r.code || "",
          unit: r.unit || "",
          qty: Number(r.qty || 0),
          bonusQty: Number(r.bonus_qty || 0),
          price: Number(r.price || 0),
          discount: Number(r.discount || 0),
          tax: Number(r.tax || 0),
          total: Number(r.total || 0)
        };
      },
      itemToCloud: function (pur) {
        return (pur.items || []).map(function (it, idx) {
          var itemId = it.id || (idx + 1);
          var uniqueLocalId = Number(pur.id) * 1000 + Number(itemId);
          return {
            id: detUuid("purchase_items", uniqueLocalId),
            org_id: DATA.orgId(),
            local_id: uniqueLocalId,
            purchase_id: detUuid("purchases", pur.id),
            product_id: (it.productId || "").toString(),
            product_name: it.nameAr || "",
            unit: it.unit || "",
            code: it.code || "",
            discount: Number(it.discount || 0),
            tax: Number(it.tax || 0),
            qty: Number(it.qty || 0),
            bonus_qty: Number(it.bonusQty || 0),
            price: Number(it.price || 0),
            total: Number(it.total || 0)
          };
        });
      }
    },
    // ============ المرتجعات (بناء 108) ============
    // نفس نمط الفواتير بالظبط: سطر رئيسي + أصناف، ومعرّف ثابت (detUuid)
    // عشان الجهاز التاني ما يكررش السطر.
    sale_returns: {
      local: function () { return W.sale_returns || []; },
      toCloud: function (r) {
        return {
          id: detUuid("sale_returns", r.id), org_id: DATA.orgId(), local_id: r.id,
          return_no: r.returnNumber || r.returnNo || String(r.id),
          doc_date: docDate(r),
          sale_local_id: (r.saleId != null && !Number.isNaN(Number(r.saleId))) ? Number(r.saleId) : null,
          customer: r.customerName || r.customer || "",
          customer_id: localIdStr(r.customerId),
          settlement: r.settlement || "",
          payment_method: r.paymentMethod || "",
          treasury_id: (r.treasuryId != null ? String(r.treasuryId) : ""),
          store: r.warehouse || r.store || "",
          notes: r.notes || "",
          grand_total: r.grandTotal || 0
        };
      },
      fromCloud: function (r) {
        return {
          id: r.local_id,
          returnNo: r.return_no, returnNumber: r.return_no,
          date: cleanDate(r.doc_date), returnDate: cleanDate(r.doc_date),
          saleId: (r.sale_local_id == null ? null : Number(r.sale_local_id)),
          customerId: localIdNum(r.customer_id),
          customer: r.customer || "", customerName: r.customer || "",
          settlement: r.settlement || "",
          paymentMethod: r.payment_method || "",
          treasuryId: (r.treasury_id && !Number.isNaN(Number(r.treasury_id))) ? Number(r.treasury_id) : (r.treasury_id || null),
          store: r.store || "", warehouse: r.store || "",
          notes: r.notes || "",
          grandTotal: Number(r.grand_total || 0),
          status: "posted",
          items: []
        };
      },
      itemsTable: "sale_return_items",
      itemFromCloud: function (r) {
        // local_id = رقم المرتجع ×1000 + رقم السطر → نرجّعه لرقم السطر عشان إعادة الدفع ما تكررش الأصناف
        return {
          id: decodeItemLocalId(r.local_id),
          productId: r.product_id || "", nameAr: r.product_name || "",
          unit: r.unit || "", code: r.code || "",
          discount: Number(r.discount || 0), tax: Number(r.tax || 0),
          qty: Number(r.qty || 0), price: Number(r.price || 0), total: Number(r.total || 0)
        };
      },
      itemToCloud: function (ret) {
        return (ret.items || []).map(function (it, idx) {
          var itemId = it.id || (idx + 1);
          var uniqueLocalId = Number(ret.id) * 1000 + Number(itemId);
          return {
            id: detUuid("sale_return_items", uniqueLocalId),
            org_id: DATA.orgId(), local_id: uniqueLocalId,
            return_id: detUuid("sale_returns", ret.id),
            product_id: (it.productId || "").toString(),
            product_name: it.nameAr || "",
            unit: it.unit || "", code: it.code || "",
            discount: Number(it.discount || 0), tax: Number(it.tax || 0),
            qty: Number(it.qty || 0), price: Number(it.price || 0), total: Number(it.total || 0)
          };
        });
      }
    },
    purchase_returns: {
      local: function () { return W.purchase_returns || []; },
      toCloud: function (r) {
        return {
          id: detUuid("purchase_returns", r.id), org_id: DATA.orgId(), local_id: r.id,
          return_no: r.returnNumber || r.returnNo || String(r.id),
          doc_date: docDate(r),
          purchase_local_id: (r.purchaseId != null && !Number.isNaN(Number(r.purchaseId))) ? Number(r.purchaseId) : null,
          supplier: r.supplierName || r.supplier || "",
          supplier_id: localIdStr(r.supplierId),
          settlement: r.settlement || "",
          payment_method: r.paymentMethod || "",
          treasury_id: (r.treasuryId != null ? String(r.treasuryId) : ""),
          store: r.warehouse || r.store || "",
          notes: r.notes || "",
          grand_total: r.grandTotal || 0
        };
      },
      fromCloud: function (r) {
        return {
          id: r.local_id,
          returnNo: r.return_no, returnNumber: r.return_no,
          date: cleanDate(r.doc_date), returnDate: cleanDate(r.doc_date),
          purchaseId: (r.purchase_local_id == null ? null : Number(r.purchase_local_id)),
          supplierId: localIdNum(r.supplier_id),
          supplier: r.supplier || "", supplierName: r.supplier || "",
          settlement: r.settlement || "",
          paymentMethod: r.payment_method || "",
          treasuryId: (r.treasury_id && !Number.isNaN(Number(r.treasury_id))) ? Number(r.treasury_id) : (r.treasury_id || null),
          store: r.store || "", warehouse: r.store || "",
          notes: r.notes || "",
          grandTotal: Number(r.grand_total || 0),
          status: "posted",
          items: []
        };
      },
      itemsTable: "purchase_return_items",
      itemFromCloud: function (r) {
        // local_id = رقم المرتجع ×1000 + رقم السطر → نفكّه لرقم السطر (زي جدول الفاتورة بالظبط)
        return {
          id: decodeItemLocalId(r.local_id),
          productId: r.product_id || "", nameAr: r.product_name || "",
          unit: r.unit || "", code: r.code || "",
          discount: Number(r.discount || 0), tax: Number(r.tax || 0),
          qty: Number(r.qty || 0), price: Number(r.price || 0), total: Number(r.total || 0)
        };
      },
      itemToCloud: function (ret) {
        return (ret.items || []).map(function (it, idx) {
          var itemId = it.id || (idx + 1);
          var uniqueLocalId = Number(ret.id) * 1000 + Number(itemId);
          return {
            id: detUuid("purchase_return_items", uniqueLocalId),
            org_id: DATA.orgId(), local_id: uniqueLocalId,
            return_id: detUuid("purchase_returns", ret.id),
            product_id: (it.productId || "").toString(),
            product_name: it.nameAr || "",
            unit: it.unit || "", code: it.code || "",
            discount: Number(it.discount || 0), tax: Number(it.tax || 0),
            qty: Number(it.qty || 0), price: Number(it.price || 0), total: Number(it.total || 0)
          };
        });
      }
    },
    supplier_txs: {
      local: function () { return W.supplier_txs || []; },
      toCloud: function (r) {
        var row = { id: detUuid("supplier_txs", r.id), org_id: DATA.orgId(), local_id: r.id,
          supplier_id: localIdStr(r.supplierId), doc_date: docDate(r),
          type: r.type || "", amount: r.amount || 0,
          description: r.desc || r.description || "",
          debit: r.debit || 0, credit: r.credit || 0 };
        // 🆕 بناء 199 (بند #15ب): مصدر السداد بيترفع بس بعد ترحيل ٦٣ (وإلا PostgREST يرفض الصف)
        if (HAS_TX_RECEIPT) { var c1 = partyRecvCols(r); row.treasury_id = c1.treasury_id; row.treasury_name = c1.treasury_name; row.payment_method = c1.payment_method; }
        return row;
      },
      fromCloud: function (r) {
        // السطور القديمة مفيهاش debit/credit (اتسجلت نوع/مبلغ بس) → نشتقهم
        var d = Number(r.debit || 0), c = Number(r.credit || 0);
        if (!d && !c && r.amount) {
          if (String(r.type || "").indexOf("مرتجع") !== -1 || String(r.description || "").indexOf("مرتجع") !== -1) c = Number(r.amount);
          else d = Number(r.amount);
        }
        return partyRecvOut(r, { id: r.local_id, supplierId: localIdNum(r.supplier_id), date: cleanDate(r.doc_date),
          createdAt: r.created_at || null,
          type: r.type || "", amount: Number(r.amount || 0),
          desc: r.description || "", debit: d, credit: c });
      }
    },
    customer_txs: {
      local: function () { return W.customer_txs || []; },
      toCloud: function (r) {
        var row = { id: detUuid("customer_txs", r.id), org_id: DATA.orgId(), local_id: r.id,
          customer_id: localIdStr(r.customerId), doc_date: docDate(r),
          description: r.desc || "", debit: r.debit || 0, credit: r.credit || 0 };
        if (HAS_TX_RECEIPT) { var c2 = partyRecvCols(r); row.treasury_id = c2.treasury_id; row.treasury_name = c2.treasury_name; row.payment_method = c2.payment_method; }
        return row;
      },
      fromCloud: function (r) {
        return partyRecvOut(r, { id: r.local_id, customerId: localIdNum(r.customer_id), date: cleanDate(r.doc_date),
          createdAt: r.created_at || null,
          desc: r.description || "", debit: Number(r.debit || 0), credit: Number(r.credit || 0) });
      }
    },
    vouchers: {
      local: function () { return W.vouchers; },
      toCloud: function (r) {
        var row = { id: detUuid("vouchers", r.id), org_id: DATA.orgId(), local_id: r.id,
          no: r.no || r.id, doc_date: docDate(r), kind: r.kind || r.type || "in",
          treasury_id: (r.treasuryId || "").toString(), account_id: (r.accountId || "").toString(),
          amount: r.amount || 0, notes: r.notes || r.desc || "" };
        // 🆕 بناء 184: وسم السند (refType/refId) بيترفع بس لو العمودان موجودان على السحابة
        // (ترحيل ٥٦). قبل الترحيل منبعتهمش خالص وإلا PostgREST يرفض الصف كله (42703)
        // ⇒ مزامنة السندات كلها تقف — نفس درس عمود unit في بناء ١١٧.
        if (HAS_VOUCHER_REFS) { row.ref_type = r.refType || ""; row.ref_id = r.refId || ""; }
        return row;
      },
      fromCloud: function (r) {
        var k = r.kind || "in";
        return { id: r.local_id, no: r.no, date: cleanDate(r.doc_date), kind: k, type: k,
          treasuryId: Number(r.treasury_id || 0), accountId: Number(r.account_id || 0),
          amount: Number(r.amount || 0), desc: r.notes || "", notes: r.notes || "",
          refType: r.ref_type || "", refId: r.ref_id || "" };
      }
    },
    journal_entries: {
      local: function () { return W.journalEntries; },
      toCloud: function (r) {
        // 🆕 بناء 118: app.js بيخزّن القيد بأسماء number/desc/ref — والعمود اسمه jrn_no/description/ref_type.
        // من غير الفallback ده كان كل قيد يدوي بيركب السحابة «بلا بيان وبلا رقم حقيقي».
        // 🧱 بناء 470: صف سحابي بلا local_id (الافتتاحي BAL:OPEN) بياخد رقمًا محليًا سالبًا.
        // ممنوع نرفع رقمًا سالبًا مكان local_id، وممنوع نعمل صف جديد: بنحدّث نفس صف السحابة بمعرّفه.
        var neg = r && Number(r.id) < 0;
        var lid = neg ? (r.local_id != null ? r.local_id : null) : r.id;
        return { id: (neg && r.cloudId) ? r.cloudId : detUuid("journal_entries", r.id),
          org_id: DATA.orgId(), local_id: lid,
          jrn_no: r.jrnNo || r.number || (neg ? null : r.id), doc_date: docDate(r), ref_type: r.refType || r.ref || "",
          ref_id: (r.refId || "").toString(), description: r.description || r.desc || "" };
      },
      fromCloud: function (r) {
        // 🆕 بناء 118: ترجيع نفس أسماء الحقول اللي شاشة «القيود اليومية» بتقرأها
        // (number/desc/ref/debit/credit). قبل كده كانت بترجع jrnNo/description فقط ⇒
        // الجدول بيطلع صفوف فاضية بعد أي إعادة تشغيل رغم إن البيانات موجودة على السحابة.
        // 🧱 بناء 470: قيود السحابة اللي بلا local_id (الافتتاحي BAL:OPEN) كانت بتضيع كلها على الويب.
        // mergePulled بيرمي أي صف id بتاعه null — والنتيجة كانت 390 مقابل 393.
        // الحل: نستعيد الرقم المحلي من الـ uuid الحتمي، ولو عشوائي نديه رقمًا اصطناعيًا ثابتًا.
        var lid = (r.local_id != null) ? Number(r.local_id) : localIdFromUuid("journal_entries", r.id);
        if (lid == null) lid = syntheticLocalId("journal_entries", r.id);
        return { id: lid, cloudId: r.id, number: r.jrn_no, jrnNo: r.jrn_no, date: cleanDate(r.doc_date),
          desc: r.description || "", description: r.description || "",
          ref: r.ref_type || "", refType: r.ref_type || "", refId: r.ref_id,
          debit: 0, credit: 0, lines: [] };
      },
      itemsTable: "journal_lines",
      itemFromCloud: function (r) {
        return { id: decodeItemLocalId(r.local_id), accountId: Number(r.account_id || 0), accountName: r.account_name,
          debit: Number(r.debit || 0), credit: Number(r.credit || 0) };
      },
      itemToCloud: function (en) {
        return (en.lines || []).map(function (l) {
          return { id: detUuid("journal_lines", l.id), org_id: DATA.orgId(), local_id: l.id,
            entry_id: detUuid("journal_entries", en.id),
            account_id: (l.accountId || "").toString(), account_name: l.accountName || "",
            debit: l.debit || 0, credit: l.credit || 0 };
        });
      }
    }
  };

  var W = window.MIZAN_STATE || {};
  // ربط الحالة (نضع الحيوانات في window حتى تتمكن app من ملء المرجع)
  window.MIZAN_STATE = W;
  /* 🛡 دفعة 317/dup: قناة هادئة لتسجيل أي قيد اتخطى بسبب ref_id مكرر.
     الافتراضي console فقط، وapp.js بيستبدله بـ quietGuardWarn ⇒ console + audit_logs. */
  W.journalRefAudit = W.journalRefAudit || function (key, msg) {
    try { console.warn('[MIZAN][guard] ' + msg); } catch (e) { }
  };

  // ============ رفع جدول للسحابة ============
  // القواعد الجديدة (بناء ١٠٨):
  //  ١) مفتاح السطر السحابي (id) بيتقرأ من السحابة وميتكتبش من جديد — إعادة كتابة id
  //     كانت بتيتّم أسطر الأصناف وبنقلت سطور لفواتير تانية.
  //  ٢) الحذف بيتم بس للسطور اللي الجهاز ده شافها في آخر تنزيل، وبكمية محدودة.
  // 🆕 بناء 209 (بند 16): فلتر الشركة صريحًا على كل قراءة/مسح — حتى لو سياسة
  // السحابة اتغيّرت أو الدور بقى واسعًا، الجهاز ما يلمسش صفوف شركة تانية.
  function cloudOrgId() {
    var o = DATA.orgId ? DATA.orgId() : null;
    var w = window.MIZAN_STATE || {};
    if (!o && w.org && w.org.id) o = w.org.id;
    return o || null;
  }
  function orgScoped(q) {
    var o = cloudOrgId();
    return o ? q.eq("org_id", o) : q;
  }

  /* 🧱 بناء 242 — القراءة الكاملة على دفعات (مصدر وحيد: DATA.readComplete).
     العلة المقاسة (D:/_work/temp/read_pending_b5.js): نبضة PostgREST واحدة بترجع **1000 سطر
     بحد أقصى وبلا أي خطأ** — فالقراءة من غير ترقيم كانت بتدي «أول 1000» وكمان:
       · syncOne/syncItems كانت بتبني قرارات الحذف عليها ⇒ أي سطر محذوف محليًا وكان بعد الـ1000
         على السحابة **ما اتحذفش** (شبح سحابي للأبد)، و`have.length` الناقص كان بيخلي حارسي
         «المسح الكامل» و«سقف الحذف» (wipeGuard/capDeletes) يشتغلوا على رقم غلط — و`syncOne`
         كانت بترجع true بلا أي تنبيه.
         (تصحيح مقاس: الترقيم **مافيش** منه تكرار — `detUuid` حتمي من org+table+local_id، فسطر
          محلي بيرفع نفس الـ uuid بتاعه؛ مقيس في الحارس B19 = صفر تصادم مفتاح.)
       · listLocalIds (بناء 241) كانت بتقارن الطابور بـ«أول 1000» ⇒ 269 صنفًا بانوا «ما وصلوش»
         وأعادوا الطلب كل 5 دقايق للأبد (شريط «271 تعديل»).
       · نفس السقف كان بيمنع نزول أي صنف بعد الـ1000 على أي جهاز.
     الترتيب `local_id` وحده = ثابت (القيد على السحابة org_id+local_id ⇒ وحيد لكل شركة)، وده
     مطلوب لأن مستورد Excel بيحط created_at متطابق لآلاف السطور.
     سبب الرجوع: "no-org" (مافيش شركة_session ⇒ صفر قرار) · "partial" (سقف الصفحات والصفحة
     لسه كاملة ⇒ القائمة مش كلها) · "error" (نت/صرحية/جدول مش موجود). التلاتة معناها
     «مافيش دليل» — والقرار اللي كان هيتبني عليها يتلغى (fail-safe)، ومافيش صمت:
     "error"/"partial" بيمرّوا على syncFailed (درس build 108). */
  function pagedReadAll(table, opts) {
    if (!DATA || typeof DATA.readComplete !== "function") {
      return Promise.resolve({ ok: false, reason: "error", rows: [], error: new Error("DATA.readComplete مش موجودة") });
    }
    var o = cloudOrgId();
    if (!o) return Promise.resolve({ ok: false, reason: "no-org", rows: [] });
    opts = opts || {};
    return DATA.readComplete(table, {
      select: opts.select || "id, local_id",
      order: [["local_id", true]],
      eq: [["org_id", o]],
      orgScoped: false,                              // الحصر جاي صريحًا في eq فوق
      pageSize: opts.pageSize,
      maxPages: opts.maxPages
    }).then(function (rows) {
      if (rows && rows.mizanIncomplete) return { ok: false, reason: "partial", rows: rows };
      return { ok: true, reason: "", rows: rows || [] };
    }).catch(function (e) { return { ok: false, reason: "error", rows: [], error: e }; });
  }
  function reportReadIssue(table, rd) {
    if (rd.ok || rd.reason === "no-org") return;
    syncFailed(table, rd.error || new Error(
      rd.reason === "partial" ? "قراءة «" + table + "» وقفت عند سقف الصفحات — قرار المزامنة اتلغى"
                              : "قراءة «" + table + "» ما كملتوش — قرار المزامنة اتلغى"));
  }

  // 🆕 بناء 234: أدوات رفع أسطر الأصناف/القيود للأب المتغير فقط.
  function chunkList(arr, size) {
    var out = [];
    for (var i = 0; i < (arr || []).length; i += size) out.push(arr.slice(i, i + size));
    return out;
  }

  /* 🛡 دفعة 317/dup: تعرّف على رفض الفهرس الجزئي uq_journal_org_ref_partial
     (مفتاح مستند مكرر على نفس الشركة) — مش خطأ شبكة/صلاحية. */
  function dupRefError(e) {
    var msg = String((e && e.message) || e || "");
    return (String((e && e.code) || "") === "23505" || /duplicate key/i.test(msg)) &&
      /uq_journal_org_ref_partial|MIZAN_DUP_REF/i.test(msg);
  }
  function existingJournalRef(client, row) {
    if (!row || !row.ref_id) return Promise.resolve(null);
    /* E7 fix (ported): orgScoped takes the builder returned by select(), not the one from from().
       The old order threw a TypeError before any read, so the dup handler never ran and the push wedged. */
    try {
      return orgScoped(client.from("journal_entries").select("id, local_id, ref_id"))
        .eq("ref_id", row.ref_id)
        .order("local_id", { ascending: true })
        .limit(1)
        .then(function (r) { return (r && r.data && r.data[0]) || null; })
        .catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }

  /* build 332: لا يُستبدل أبدًا قيد سحابي يخص مستندًا آخر. جهاز جديد قبل ما القيود تنزل كان بيحجز أرقام من 1
     ويرفعها، والرفع كان بيكتب فوق الصف السحابي صاحب نفس الرقم (id حتمي من local_id). هنا بنقرأ الصفوف الموجودة
     بنفس local_id قبل الرفع، وأي صف ref_id بتاعه مختلف بيتشال من الرفعة ويتحجز كقيد معلّق (القيد السحابي يفضل زي ما هو). */
  function jrnOverwriteGuard(client, rows) {
    var ids = [];
    (rows || []).forEach(function (r) { if (r && r.local_id != null) ids.push(Number(r.local_id)); });
    if (!ids.length) return Promise.resolve({ safe: rows, blocked: [] });
    var q;
    try { q = orgScoped(client.from("journal_entries").select("id, local_id, ref_id")).in("local_id", ids); }
    catch (e) { return Promise.reject(e); }
    return q.then(function (res) {
      if (!res || res.error) throw (res && res.error) || new Error("journal overwrite check failed");
      var byLid = {};
      (res.data || []).forEach(function (x) { byLid[Number(x.local_id)] = x; });
      var safe = [], blocked = [];
      rows.forEach(function (r) {
        var ex = byLid[Number(r.local_id)];
        if (ex && String(ex.ref_id || "") && String(r.ref_id || "") && String(ex.ref_id) !== String(r.ref_id)) blocked.push({ row: r, existing: ex });
        else safe.push(r);
      });
      return { safe: safe, blocked: blocked };
    });
  }
  function upsertRowsSmart(client, table, rows) {
    if (table === "journal_entries" && rows && rows.length) {
      return jrnOverwriteGuard(client, rows).then(function (g) {
        g.blocked.forEach(function (b) {
          var lid = Number(b.row.local_id);
          try {
            W.journalRefAudit("jrndup:idcollision:" + b.row.ref_id,
              "منع كتابة فوق قيد سحابي: local_id " + lid + " عند السحابة لمستند «" + b.existing.ref_id + "» والقيد المحلي لمستند «" + b.row.ref_id + "». القيد المحلي اتحجز ومارفعش.");
          } catch (ae) { }
          try { W.onJournalDup({ kind: "conflict", localId: lid, oldLocalId: lid, refId: String(b.row.ref_id || ""), cloudLines: [] }); } catch (he) { }
        });
        if (!g.safe.length) return [];
        return upsertRowsSmartRaw(client, table, g.safe);
      });
    }
    return upsertRowsSmartRaw(client, table, rows);
  }
  function upsertRowsSmartRaw(client, table, rows) {
    return client.from(table).upsert(rows, { onConflict: "id" }).select("id, local_id").then(function (u) {
      if (u && u.error) {
        var code = String((u.error && u.error.code) || "");
        var msg = String((u.error && u.error.message) || "");
        if (code === "23505" || /duplicate key/i.test(msg)) {
          return client.from(table).upsert(rows, { onConflict: "org_id,local_id" }).select("id, local_id").then(function (u2) {
            if (u2 && u2.error) throw u2.error;
            return u2.data || [];
          });
        }
        throw u.error;
      }
      return u && u.data ? u.data : [];
    });
  }

  /* 🧱 بناء 243 — «سطر بايظ واحد ما يحجزش الجدول كله»:
     العلة المقاسة: `upsert` كان بيتبعت للجدول كله في طلب واحد، وأي سطر واحد يرفضه
     trigger/قيد بيرجّع خطأ للطلب كله ⇒ الردّ `false` والطابور يرجّع **كل** الأسطر،
     فالأسطر السليمة تفشل معاه للأبد ⇒ الشريط «N تعديل معلّق» ما يصفّاش أبدًا
     (بلاغ المالك: 271 تعديل ثابتين). الحل هنا:
       · تقسيم لأجزاء ٤٠٠ سطر (كمان بيمنع سقف الردّ 1000 سطر من إنه يوهّمنا).
       · أي جزء فشل بخطأ خاص بالسطر ⇒ نقسمه نصّين لحد ما نوصل للسطر البايظ
         ونسجّله في `W.pushFailed[name]` — والباقي يترفع ويتختم ناجح.
       · أي خطأ «شامل» (نت/صلاحية/جدول مش موجود/JWT) **بيترمي زي ما هو** وبلا
         أي تسجيل — عشان التطبيق يرجّع كل السطور (fail-safe) مش جزء منهم. */
  function isWideError(e) {
    var code = String((e && e.code) || "");
    var status = Number((e && e.status) || 0);
    var msg = String((e && e.message) || e || "");
    if (code === "42501" || code === "42P01" || code === "PGRST205" ||
        code === "PGRST301" || code === "PGRST302" || code === "57014") return true;
    if (status === 401 || status === 403 || status >= 500 && status <= 599) return true;
    return /fetch|network|failed to load|load failed|timeout|timed out|offline|jwt|unauthor|permission|does not exist|schema cache|abort/i.test(msg);
  }
  function pushFailedReset(name) {
    try { if (W.pushFailed) delete W.pushFailed[name]; } catch (e) { }
  }
  function pushFailedMark(name, lid) {
    var n = Number(lid);
    if (!(n > 0)) return;
    if (!W.pushFailed) W.pushFailed = {};
    var arr = W.pushFailed[name] || (W.pushFailed[name] = []);
    if (arr.indexOf(n) < 0) arr.push(n);
  }
  function pushFailedCount(name) {
    try { return ((W.pushFailed && W.pushFailed[name]) || []).length; } catch (e) { return 0; }
  }
  function markMissingRows(rows, saved, reportName, mapLid) {
    var got = {};
    (saved || []).forEach(function (r) { if (r && r.local_id != null) got[Number(r.local_id)] = 1; });
    (rows || []).forEach(function (r) {
      if (!r || r.local_id == null) return;
      if (got[Number(r.local_id)]) return;
      pushFailedMark(reportName, mapLid ? mapLid(r.local_id) : r.local_id);
    });
  }
  /* 🧱 بناء 372: الدفعة الذرّية v2 — صف قيد واحد مكرر المفتاح (23505 على
     uq_journal_org_ref_partial) كان بيسقّط الدفعة كلها، والطابور يعيدها للأبد
     ⇒ مبيعات الجهاز ما توصلش السحابة بلا أي رسالة. هنا بنقرأ السحابة بمفاتيح
     صفوف القيود في الدفعة، وأي صف السحابة عندها نفس مفتاح المستند برقم محلي
     مختلف بنفكّه بنفس منطق السطر الواحد (resolveJournalDup: مطابق ⇒ يتشال
     محليًا، مختلف ⇒ يتعلّق للمراجعة) وبعدها الدفعة تتبعت تاني مرة واحدة. */
  function batchJournalRows(ops) {
    var out = [];
    (ops || []).forEach(function (o) {
      if (o && o.table === "journal_entries" && Array.isArray(o.rows)) out = out.concat(o.rows);
    });
    return out;
  }
  function stripBatchJournalRows(ops, chunks, kill) {
    var strip = function (list) {
      (list || []).forEach(function (o) {
        if (o && o.table === "journal_entries" && Array.isArray(o.rows)) {
          o.rows = o.rows.filter(function (r) { return !(r && kill[String(r.local_id)]); });
        }
      });
    };
    strip(ops);
    (chunks || []).forEach(strip);
  }
  function resolveBatchDupRefs(client, ops, chunks) {
    var rows = batchJournalRows(ops).filter(function (r) { return r && String(r.ref_id || "").trim(); });
    if (!rows.length) return Promise.resolve(0);
    var refs = rows.map(function (r) { return String(r.ref_id).trim(); });
    var uniq = refs.filter(function (v, i) { return refs.indexOf(v) === i; }).slice(0, 200);
    var q;
    try { q = orgScoped(client.from("journal_entries").select("id, local_id, ref_id")).in("ref_id", uniq); }
    catch (e) { return Promise.resolve(0); }
    return q.then(function (res) {
      if (!res || res.error) return 0;
      var cloudLid = {};
      (res.data || []).forEach(function (x) {
        var k = String((x && x.ref_id) || "").trim();
        if (k && cloudLid[k] == null) cloudLid[k] = Number(x.local_id);
      });
      var doomed = rows.filter(function (r) {
        var k = String(r.ref_id || "").trim();
        return cloudLid[k] != null && cloudLid[k] !== Number(r.local_id);
      });
      if (!doomed.length) return 0;
      var chain = Promise.resolve(), done = 0;
      doomed.forEach(function (r) {
        chain = chain.then(function () {
          return resolveJournalDup(client, r, "journal_entries").then(function () { done++; }, function () { });
        });
      });
      return chain.then(function () {
        var kill = {};
        doomed.forEach(function (r) { kill[String(r.local_id)] = 1; });
        stripBatchJournalRows(ops, chunks, kill);
        return done;
      });
    }).catch(function () { return 0; });
  }
  function upsertChunkResilient(client, table, rows, reportName, mapLid) {
    return upsertRowsSmart(client, table, rows).then(function (saved) {
      saved = saved || [];
      /* ردّ ناقص = مش دليل فشل مطلق، بس بنسجّل الناقص «معلّق» وبيتبعت تاني
         في الجولة الجاية (إعادة الرفع idempotent) — مفيش سطر بيضيع. */
      if (saved.length && saved.length < rows.length) markMissingRows(rows, saved, reportName, mapLid);
      return saved;
    }, function (e) {
      if (isWideError(e)) throw e;
      /* 🛡 دفعة 317/dup: مفتاح مستند مكرر على السحابة ⇒ القيد «اتخطى» بس ما يفضلش
         معلّق للأبد. بنربط الـ local_id بالصف الموجود (الأقدم) ونسجّل التخطي
         في audit_logs + console عشان يتشاف بعدين. */
      if (dupRefError(e) && rows.length === 1) {
        var dupRow = rows[0];
        return existingJournalRef(client, dupRow).then(function (old) {
          if (!old) {
            pushFailedMark(reportName, mapLid && dupRow ? mapLid(dupRow.local_id) : (dupRow ? dupRow.local_id : 0));
            return [];
          }
          try {
            W.journalRefAudit("jrndup:skip:" + String(dupRow.ref_id),
              "اتخطى رفع قيد مكرر: ref_id «" + dupRow.ref_id + "»، local_id " + dupRow.local_id +
              " — موجود فعلًا بـ local_id " + old.local_id + " (احتفظنا بالأقدم).");
          } catch (ae) { }
          /* FIX (no-merge): do NOT return {id: old.id, local_id: dup} as "saved". The caller stores it in idMap,
             and pushSubsetItems then uploads the dup row's lines under the OLDER entry (entry_id = old.id),
             which appends copies of the lines to the existing cloud row. Skip means skip: no idMap binding, no lines. */
          W.jrnDupSkip = W.jrnDupSkip || {};
          W.jrnDupSkip[Number(dupRow.local_id)] = Number(old.local_id) || 1;
          return [];
        });
      }
      if (rows.length <= 1) {
        var one = rows[0];
        pushFailedMark(reportName, mapLid && one ? mapLid(one.local_id) : (one ? one.local_id : 0));
        return [];
      }
      var mid = Math.floor(rows.length / 2);
      return upsertChunkResilient(client, table, rows.slice(0, mid), reportName, mapLid).then(function (a) {
        return upsertChunkResilient(client, table, rows.slice(mid), reportName, mapLid).then(function (b) {
          return a.concat(b);
        });
      });
    });
  }
  function upsertRowsResilient(client, table, rows, reportName, mapLid) {
    var rep = reportName || table;
    var list = rows || [];
    if (!list.length) return Promise.resolve([]);
    var out = [];
    return chunkList(list, 400).reduce(function (p, part) {
      return p.then(function () {
        return upsertChunkResilient(client, table, part, rep, mapLid).then(function (saved) {
          out = out.concat(saved);
        });
      });
    }, Promise.resolve()).then(function () { return out; });
  }
  function mapItemLidToParent(lid) { return Math.floor(Number(lid) / 1000); }

  function deleteIdList(client, table, idList) {
    var list = (idList || []).filter(Boolean);
    if (!list.length) return Promise.resolve();
    return Promise.all(chunkList(list, 100).map(function (part) {
      return client.from(table).delete().in("id", part).then(function (d) {
        if (d && d.error) throw d.error;
      });
    }));
  }

  // أسطر الأب المتغير: نرفع أسطره الحالية، ونمسح فقط الأسطر القديمة اللي الجهاز شافها
  // (نفس حارس seenIds في syncItems) — مش بنمسح أسطر أضافها جهاز تاني بعد آخر تنزيل.
  function pushSubsetItems(name, ids, removed) {
    var meta = META[name];
    if (!meta || !meta.itemsTable) return Promise.resolve(true);
    var itemsTable = meta.itemsTable;
    var parentField = meta.itemsParentField || PARENT_OF[itemsTable];
    if (!parentField) return Promise.resolve(true);
    var client = DATA.client();
    var idMap = (W.idMap && W.idMap[name]) || {};
    var itemMap = (W.idMap && W.idMap[itemsTable]) || {};
    var local = meta.local() || [];
    var byId = {};
    local.forEach(function (p) { if (p && p.id != null) byId[Number(p.id)] = p; });
    var keep = {};
    var emptyKids = {};   // بناء 260: آباء أسطرهم المحلية فاضية ⇒ صفر مسح سحابي لسطورهم
    (ids || []).forEach(function (raw) {
      var id = Number(raw);
      var p = byId[id];
      if (!p) return;
      keep[id] = 0;
    });
    var rows = [];
    (ids || []).forEach(function (raw) {
      var id = Number(raw);
      var p = byId[id];
      var pUuid = idMap[id];
      if (!p || !pUuid) return;
      var mapped = meta.itemToCloud(p) || [];
      mapped.forEach(function (row, idx) {
        if (!row) return;
        row.local_id = id * 1000 + (idx + 1);
        row[parentField] = pUuid;
        row.id = detUuid(itemsTable, row.local_id);
        rows.push(row);
      });
      keep[id] = Math.min(mapped.length, 999);
      /* 🧱 بناء 260: أب «مغيّر» بس أسطره المحلية فاضية = السطور ما وصلتارش للجهاز ده
         (قيد مسحوب من السحابة بلا أسطر)، وده **مش** معناه إن المستخدم مسح أسطره.
         بلا الوقاية دي الطابور بيمسح كل أسطر الأب من السحابة ⇒ القيد يفقد مبالغه على
         كل الأجهزة. الحذف الحقيقي بيمشي من `removed` (الأب نفسه راح). */
      if (!mapped.length) emptyKids[id] = 1;
    });
    var changedParents = {};
    (ids || []).forEach(function (id) { changedParents[Number(id)] = 1; });
    (removed || []).forEach(function (id) { changedParents[Number(id)] = 1; });
    var stale = [];
    Object.keys(itemMap).forEach(function (k) {
      var lid = Number(k);
      if (!lid) return;
      var pid = Math.floor(lid / 1000);
      if (emptyKids[pid]) return;
      if (!changedParents[pid]) return;
      if (keep[pid] != null && (lid % 1000) <= keep[pid]) return;
      if (itemMap[k]) stale.push(itemMap[k]);
    });
    var chain = Promise.resolve();
    if (rows.length) {
      /* 🧱 بناء 243: سطر صنف بايظ واحد ما يحجزش الفاتورة كلها — والتسجيل باسم
         الأب (sales/purchases…) عشان التطبيق يرجّع **الأب** للطابور ويعيد محاولته. */
      chain = upsertRowsResilient(client, itemsTable, rows, name, mapItemLidToParent).then(function (saved) {
        rememberIds(itemsTable, saved);
      });
    }
    if (stale.length) {
      var staleSet = {};
      stale.forEach(function (id) { staleSet[id] = 1; });
      chain = chain.then(function () { return deleteIdList(client, itemsTable, stale); }).then(function () {
        Object.keys(itemMap).forEach(function (k) {
          if (staleSet[itemMap[k]]) delete itemMap[k];
        });
      });
    }
    return chain.then(function () { return true; }).catch(function (e) {
      syncFailed(itemsTable, e);
      return false;
    });
  }

  // 🆕 بناء 232/233: رفع الصفوف المتغيرة فقط بدل الجدول كامل مع كل حفظ.
  // ids = أرقام local_id المتغيرة، removed = أرقام local_id المحذوفة محليًا.
  // لا نعمل select للجدول كامل: الهوية السحابية من W.idMap، والصفوف الجديدة فقط
  // بنسأل عليها بنداء مصغّر (id, local_id) مقسّم لدفعات.
  function pushSubsetRows(name, ids, removed, rowsOverride) {
    var meta = META[name];
    /* 🧱 بناء 430: بعد ما نعرف إن بصمة الجهاز قديمة (STALE_RESET_EPOCH) مفيش أي محاولة
       رفع تانية — لا دفعة ولا احتياطي. الجهاز هيتحدّث ويعيد التحميل بدل ما يفضل يحاول. */
    if (W.staleEpochSeen) return Promise.resolve(false);
    if (!meta || !DATA.isOnline() || !DATA.client()) return Promise.resolve(false);
    /* 🧱 بناء 243: كل محاولة رفع بتبدأ بقائمة فشل فاضية — عشان اللي يرجع
       للتطبيق يبقى فشل **المحاولة دي** بس، مش بقايا محاولة قديمة. */
    pushFailedReset(name);
    var local = rowsOverride || (meta.local && meta.local()) || [];
    var want = {};
    (ids || []).forEach(function (id) { var n = Number(id); if (n > 0) want[n] = 1; });
    var rows = local.filter(function (r) { return want[Number(r.id)] && !syncRejectHas(name, r.id); }).map(function (r) {
      return meta.toCloud(r);
    });
    var rem = (removed || []).map(Number).filter(function (n) { return n > 0; });
    /* 🧱 بناء 244: «مطلوب رفع رقم مش موجود في القائمة المحلية» = فشل مش نجاح.
       قبل كده كان بيرجّع true فيتفرّغ الطابور من غير ما يترفع أي صف (نجاح كاذب).
       true بس لما يكون مفيش أي رقم مطلوب أصلًا (مافيش شغل). */
    if (!rows.length && !rem.length) return Promise.resolve(Object.keys(want).length === 0);
    // حذف جماعي غير طبيعي ⇒ نرجع للمزامنة الكاملة (بحماياتها) بدل حذف واسع.
    /* 🧱 بناء 422/109: الحذف الكبير اللي المستخدم عمله بنفسه كان بيتبعت للمزامنة الكاملة،
       وهناك capDeletes/wipeGuard بيرموا قائمة الحذف ويرجّعوا «نجاح» من غير مسح ⇒ الصفوف ترجع
       مع أول سحب (بلاغ: احذف فاتورة، اعمل تحديث، ترجع). الحماية اللي لازم تفضل هي «الجهاز فاضي
       والسحابة مليانة» بس. غير كده بنمسح على دفعات في حدود الحد الآمن. */
    if (rem.length && !local.length) {
      syncFailed(name, new Error("deletes_blocked_local_empty"));
      return Promise.resolve(false);
    }
    var client = DATA.client();
    W.idMap = W.idMap || {};
    var idMap = W.idMap[name] || (W.idMap[name] = {});
    var missing = [];
    rows.forEach(function (row) {
      if (idMap[Number(row.local_id)] == null && missing.indexOf(Number(row.local_id)) < 0) {
        missing.push(Number(row.local_id));
      }
    });
    rem.forEach(function (id) {
      if (idMap[id] == null && missing.indexOf(id) < 0) missing.push(id);
    });
    var ready = Promise.resolve();
    if (missing.length) {
      var parts = [];
      for (var i = 0; i < missing.length; i += 200) parts.push(missing.slice(i, i + 200));
      ready = Promise.all(parts.map(function (part) {
        return orgScoped(client.from(name).select("id, local_id")).in("local_id", part).then(function (res) {
          if (res && res.error) throw res.error;
          (res.data || []).forEach(function (r) {
            if (r && r.local_id != null) idMap[Number(r.local_id)] = r.id;
          });
        });
      }));
    }
    return ready.then(function () {
      rows.forEach(function (row) {
        var cid = idMap[Number(row.local_id)];
        if (cid) row.id = cid;
      });
      var chain = Promise.resolve();
      if (rem.length) {
        /* 🧱 بناء 422/109: الحذف على دفعات في حدود الحد الآمن — بدل ما يترمي بالكامل. */
        var dcap = Math.max(5, Math.floor(local.length * 0.25));
        var dparts = [];
        if (rem.length <= dcap) dparts.push(rem);
        else for (var di = 0; di < rem.length; di += dcap) dparts.push(rem.slice(di, di + dcap));
        dparts.forEach(function (part) {
          chain = chain.then(function () {
            return orgScoped(client.from(name).delete()).in("local_id", part).then(function (d) {
              if (d && d.error) throw d.error;
              part.forEach(function (id) { delete idMap[Number(id)]; });
            });
          });
        });
      }
      if (rows.length) {
        chain = chain.then(function () {
          return upsertRowsResilient(client, name, rows, name).then(function (saved) {
            saved.forEach(function (r) {
              if (r && r.local_id != null) idMap[Number(r.local_id)] = r.id;
            });
          });
        });
      }
      return chain.then(function () {
        return pushSubsetItems(name, ids, rem);
      }).then(function (itemsOk) {
        if (itemsOk === false) return false;
        /* 🧱 بناء 243: فيه سطور اتسجّلت فاشلة ⇒ المحاولة مش ناجحة كاملة.
           التطبيق هياخد قائمة الفشل دي ويحتفظ بالمعلّق فعلًا بس. */
        if (pushFailedCount(name)) return false;
        // الهوية السحابية بتتسجّل من رد upsert نفسه (saved) — مش من row.id
        // المحسوب محليًا، عشان مسار fallback (org_id,local_id) ممكن يرجّع id مختلف.
        W.lastSyncAt = Date.now();
        W.lastSyncTable = name;
        return true;
      });
    }).catch(function (e) {
      if (isStaleEpochReject(e)) { handleStaleEpoch(e); return false; }
      try { W.lastPushErr = W.lastPushErr || {}; W.lastPushErr[name] = e; } catch (x) { }
      syncFailed(name, e);
      return false;
    });
  }

  // 🆕 بناء 236: تجميع رفع الجداول المتغيرة في RPC واحدة.
  // الوضع الافتراضي متوقف (W.batchRows=false) حتى لا تتأثر الاختبارات/المسارات المباشرة.
  var BATCH_TABLES = {
    products: 1, accounts: 1, sales: 1, purchases: 1, sale_returns: 1,
    purchase_returns: 1, customer_txs: 1, supplier_txs: 1, vouchers: 1,
    treasury: 1, journal_entries: 1
  };
  var BATCH_RANK = {
    treasury: 1, products: 2, accounts: 3, sales: 4, purchases: 4, sale_returns: 4,
    purchase_returns: 4, journal_entries: 4, customer_txs: 5, supplier_txs: 5, vouchers: 5,
    sale_items: 6, purchase_items: 6, sale_return_items: 6, purchase_return_items: 6,
    journal_lines: 6
  };
  var rowBatch = { ops: {}, timer: null, busy: false, again: false, waiters: [], hold: 0, atomic: false };

  function useBatchRows() {
    W.batchRows = true;
  }

  function batchSupported(name) {
    return !!BATCH_TABLES[name];
  }

  function buildBatchOp(name, ids, removed, rowsOverride) {
    var meta = META[name];
    if (!meta) return null;
    var local = rowsOverride || (meta.local && meta.local()) || [];
    var want = {};
    (ids || []).forEach(function (id) { var n = Number(id); if (n > 0) want[n] = 1; });
    var idMap = (W.idMap && W.idMap[name]) || {};
    var rows = local.filter(function (r) { return want[Number(r.id)] && !syncRejectHas(name, r.id); }).map(function (r) {
      var row = meta.toCloud(r);
      var cid = idMap[Number(r.id)];
      if (cid) row.id = cid;
      return row;
    });
    var rem = (removed || []).map(Number).filter(function (n) { return n > 0; });
    if (!rows.length && !rem.length) return null;
    var out = { name: name, ops: [{ table: name, rows: rows, deletes: rem }], itemTable: null, itemDeletes: [] };
    if (!meta.itemsTable) return out;
    var itemsTable = meta.itemsTable;
    var parentField = meta.itemsParentField || PARENT_OF[itemsTable];
    if (!parentField) return out;
    var itemMap = (W.idMap && W.idMap[itemsTable]) || {};
    var byId = {};
    local.forEach(function (p) { if (p && p.id != null) byId[Number(p.id)] = p; });
    var keep = {};
    var emptyKids = {};   // بناء 260: آباء أسطرهم المحلية فاضية ⇒ صفر مسح سحابي لسطورهم
    (ids || []).forEach(function (raw) {
      var id = Number(raw);
      if (!byId[id]) return;
      keep[id] = 0;
    });
    var itemRows = [];
    (ids || []).forEach(function (raw) {
      var id = Number(raw);
      var p = byId[id];
      if (!p) return;
      var pUuid = idMap[id] || detUuid(name, id);
      var mapped = meta.itemToCloud(p) || [];
      mapped.forEach(function (row, idx) {
        if (!row) return;
        row.local_id = id * 1000 + (idx + 1);
        row[parentField] = pUuid;
        row.id = detUuid(itemsTable, row.local_id);
        row._parent_local_id = id;
        itemRows.push(row);
      });
      keep[id] = Math.min(mapped.length, 999);
      /* 🧱 بناء 260: أب «مغيّر» بس أسطره المحلية فاضية = السطور ما وصلتارش للجهاز ده
         (قيد مسحوب من السحابة بلا أسطر)، وده **مش** معناه إن المستخدم مسح أسطره.
         بلا الوقاية دي الطابور بيمسح كل أسطر الأب من السحابة ⇒ القيد يفقد مبالغه على
         كل الأجهزة. الحذف الحقيقي بيمشي من `removed` (الأب نفسه راح). */
      if (!mapped.length) emptyKids[id] = 1;
    });
    var changedParents = {};
    (ids || []).forEach(function (id) { changedParents[Number(id)] = 1; });
    (removed || []).forEach(function (id) { changedParents[Number(id)] = 1; });
    var stale = [];
    Object.keys(itemMap).forEach(function (k) {
      var lid = Number(k);
      if (!lid) return;
      var pid = Math.floor(lid / 1000);
      if (emptyKids[pid]) return;
      if (!changedParents[pid]) return;
      if (keep[pid] != null && (lid % 1000) <= keep[pid]) return;
      if (itemMap[k]) stale.push(itemMap[k]);
    });
    if (itemRows.length || stale.length) out.ops.push({ table: itemsTable, rows: itemRows, deletes: stale });
    out.itemTable = itemsTable;
    out.itemDeletes = stale;
    return out;
  }

  /* بناء 336 (وحدة ذرّية): أثناء الإمساك (hold) كل الطوابير بتتجمّع في دفعة واحدة = معاملة واحدة
     على السيرفر (الفاتورة + المخزون + الخزينة + الطرف + القيد). فشل الدفعة = كل حاجة ترجع للطابور
     مع بعض، مفيش رفع جزئي لكل جدول لوحده. */
  function unitBegin() { rowBatch.hold++; }
  function unitEnd() {
    if (rowBatch.hold > 0) rowBatch.hold--;
    if (rowBatch.hold === 0 && Object.keys(rowBatch.ops).length) scheduleBatch(0);
  }
  function scheduleBatch(delay) {
    if (rowBatch.hold > 0) return;
    if (rowBatch.timer) return;
    rowBatch.timer = setTimeout(function () {
      rowBatch.timer = null;
      flushRowBatch();
    }, delay || 20);
  }

  function queueRowBatch(name, ids, removed, rowsOverride) {
    if (rowBatch.hold > 0) rowBatch.atomic = true;
    var slot = rowBatch.ops[name];
    if (!slot) slot = rowBatch.ops[name] = { ids: {}, removed: {}, rowsOverride: rowsOverride };
    else if (rowsOverride) slot.rowsOverride = rowsOverride;
    (ids || []).forEach(function (id) { var n = Number(id); if (n > 0) slot.ids[n] = 1; });
    (removed || []).forEach(function (id) { var n = Number(id); if (n > 0) slot.removed[n] = 1; });
    return new Promise(function (resolve) {
      rowBatch.waiters.push({ name: name, resolve: resolve });
      scheduleBatch(20);
    });
  }

  function applyBatchMap(map) {
    if (!map || typeof map !== "object") return;
    W.idMap = W.idMap || {};
    Object.keys(map).forEach(function (table) {
      var mm = W.idMap[table] || (W.idMap[table] = {});
      (map[table] || []).forEach(function (r) {
        if (r && r.local_id != null && r.id) mm[Number(r.local_id)] = r.id;
      });
    });
  }

  function settleBatch(waiters, perName, allOk) {
    waiters.forEach(function (w) {
      var ok = allOk ? true : (perName[w.name] === true);
      w.resolve(ok);
    });
    rowBatch.busy = false;
    if (rowBatch.again) {
      rowBatch.again = false;
      scheduleBatch(30);
    } else if (Object.keys(rowBatch.ops).length) {
      scheduleBatch(30);
    }
  }

  function fallbackBatch(pending, built, waiters, rpcErr) {
    var names = Object.keys(pending);
    var perName = {};
    var iso = [];
    return Promise.all(names.map(function (n) {
      var ids = Object.keys(pending[n].ids).map(Number);
      var rem = Object.keys(pending[n].removed).map(Number);
      var rowsOverride = pending[n].rowsOverride;
      return pushSubsetRows(n, ids, rem, rowsOverride).then(function (ok) { return { n: n, ok: ok === true, ids: ids }; })
        .catch(function (err) { return { n: n, ok: false, err: err, ids: ids }; });
    })).then(function (list) {
      list.forEach(function (x) {
        perName[x.n] = x.ok;
        if (x.ok) return;
        var err = x.err || (W.lastPushErr && W.lastPushErr[x.n]) || rpcErr;
        if (isStaleEpochReject(err)) { handleStaleEpoch(err); return; }
        /* 🧱 بناء 423: جدول اترفض رفض دائم ⇒ نسجّل سطوره «مرفوضة» وبنوقف إعادة المحاولة
           التلقائية، وبنسيب باقي الجداول ترفع عادي. */
        if (isPermanentReject(err)) {
          /* 🧱 بناء 425: بنعزل السطر المرفوض بدل ما نلطّخ الدفعة كلها. */
          iso.push(pushIsolateRejects(x.n, x.ids || [], [], (pending[x.n] || {}).rowsOverride,
            err && (err.message || err.details || err)));
        }
      });
      return Promise.all(iso).then(function () {
        /* 🧱 بناء 429: لو السبب بصمة تفريغ قديمة (STALE_RESET_EPOCH) مفيش «فشل رفع» نعرضه —
           رسالة التفريغ هي اللي بتظهر، وإعادة التحميل بتمسح الكاش وتسحب الحالة النظيفة. */
        if (!W.staleEpochSeen && list.some(function (x) { return !x.ok; })) syncFailed("rows_batch", rpcErr);
        settleBatch(waiters, perName, false);
      });
    });
  }

  function flushRowBatch() {
    if (rowBatch.busy) { rowBatch.again = true; return; }
    rowBatch.busy = true;
    var atomic = rowBatch.atomic;
    rowBatch.atomic = false;
    var pending = rowBatch.ops;
    rowBatch.ops = {};
    var waiters = rowBatch.waiters;
    rowBatch.waiters = [];
    var names = Object.keys(pending);
    if (!names.length) { rowBatch.busy = false; return; }
    var built = {}, ops = [];
    names.sort(function (a, b) { return (BATCH_RANK[a] || 50) - (BATCH_RANK[b] || 50); }).forEach(function (name) {
      var ids = Object.keys(pending[name].ids).map(Number);
      var rem = Object.keys(pending[name].removed).map(Number);
      var rowsOverride = pending[name].rowsOverride;
      var op = buildBatchOp(name, ids, rem, rowsOverride);
      if (!op) return;
      built[name] = op;
      op.ops.forEach(function (o) { ops.push(o); });
    });
    if (!ops.length) {
      var empty = {};
      var allEmpty = true;
      names.forEach(function (n) {
        var reqCount = Object.keys(pending[n].ids).length + Object.keys(pending[n].removed).length;
        empty[n] = reqCount === 0;
        if (reqCount > 0) allEmpty = false;
      });
      settleBatch(waiters, empty, allEmpty);
      return;
    }
    var count = 0;
    ops.forEach(function (o) { count += (o.rows || []).length + (o.deletes || []).length; });
    /* 🧱 بناء 339: حركات المخزون (فروق) بتترفع مع نفس الدفعة الذرّية ويطبّقها السيرفر مرة واحدة */
    var sentMoves = [];
    try { sentMoves = (window.MIZAN_STOCK_MOVES && window.MIZAN_STOCK_MOVES.get()) || []; } catch (e) { sentMoves = []; }
    var useV2 = W.v2Missing !== true;
    if (sentMoves.length && useV2) {
      ops.push({ table: "stock_moves", rows: sentMoves.slice(0, 3000), deletes: [] });
      sentMoves = sentMoves.slice(0, 3000);
      count += sentMoves.length;
    }
    var payload = null;
    try { payload = JSON.stringify(ops); } catch (e) { payload = null; }
    if (!payload) {
      fallbackBatch(pending, built, waiters, new Error("batch too large"));
      return;
    }
    /* 🧱 بناء 340: دفعة كبيرة (> 1200 سطر أو > 800KB) ما بقتش بترجع للمسار المباشر المطلق
       (كان بيرفع الرصيد المطلق وحركات المخزون لسه في الطابور ⇒ عدّ مزدوج). بتتقسّم لقطع
       بالترتيب (الآباء قبل الأسطر) وكل قطعة RPC ذرّية، والحركات (uid فريد) مع آخر قطعة؛
       أي قطعة تفشل ⇒ الدفعة كلها ترجع للطابور وتتعاد (الرفع idempotent بالمفتاح). */
    var CHUNK_ROWS = 1000, CHUNK_BYTES = 600000;
    var chunks = [];
    if (payload.length > CHUNK_BYTES || count > CHUNK_ROWS) {
      var cur = [], curRows = 0, curBytes = 0;
      var flushChunk = function () { if (cur.length) chunks.push(cur); cur = []; curRows = 0; curBytes = 0; };
      ops.forEach(function (o) {
        var rows = o.rows || [], dels = o.deletes || [];
        var items = rows.map(function (r) { return { r: r }; }).concat(dels.map(function (d) { return { d: d }; }));
        var piece = null;
        var startPiece = function () { piece = { table: o.table, rows: [], deletes: [] }; cur.push(piece); };
        if (!items.length) { startPiece(); return; }
        startPiece();
        items.forEach(function (it) {
          var sz = JSON.stringify(it.r || it.d).length;
          if (curRows > 0 && (curRows + 1 > CHUNK_ROWS || curBytes + sz > CHUNK_BYTES)) {
            var keepTable = o.table;
            flushChunk();
            piece = { table: keepTable, rows: [], deletes: [] }; cur.push(piece);
          }
          if (it.r) piece.rows.push(it.r); else piece.deletes.push(it.d);
          curRows++; curBytes += sz;
        });
      });
      flushChunk();
    } else {
      chunks = [ops];
    }
    Promise.resolve().then(function () {
      // 🛡 حارس التفريغ: نمرر بصمة الجهاز صراحة للـ RPC بجانب الهيدر (السيرفر يفضّل البارامتر).
      var ep = (DATA.currentResetEpoch && DATA.currentResetEpoch()) || 0;
      var send = function () {
        var merged = {}, movesApplied;
        var chain = Promise.resolve();
        chunks.forEach(function (part, ci) {
          chain = chain.then(function () {
            return DATA.client().rpc(useV2 ? "mizan_sync_batch_v2" : "mizan_sync_batch", { p_ops: part, p_epoch: ep > 0 ? ep : null }).then(function (r) {
              if (r && r.error) throw r.error;
              var d = r && r.data;
              if (d && typeof d === "object") {
                if (d.stock_moves_applied !== undefined) { movesApplied = (movesApplied || 0) + Number(d.stock_moves_applied || 0); }
                Object.keys(d).forEach(function (t) {
                  if (t === "stock_moves_applied") return;
                  if (Array.isArray(d[t])) merged[t] = (merged[t] || []).concat(d[t]);
                });
              }
            });
          });
        });
        return chain.then(function () {
          if (movesApplied !== undefined) merged.stock_moves_applied = movesApplied;
          return { data: merged };
        });
      };
      /* 🧱 بناء 372: قيد مكرر المفتاح كان بيسقّط الدفعة الذرّية كلها للأبد ⇒ مبيعات الجهاز
         ما توصلش السحابة بلا رسالة. نفكّ الصفوف المكررة ونعيد الإرسال مرة واحدة. */
      return send().catch(function (e) {
        if (!(useV2 && dupRefError(e))) throw e;
        return resolveBatchDupRefs(DATA.client(), ops, chunks).then(function (n) {
          if (!n) throw e;
          return send();
        });
      });
    }).then(function (res) {
      if (res && res.error) throw res.error;
      if (res && res.data && typeof res.data === "object" && res.data.stock_moves_applied !== undefined) { try { W.lastMovesApplied = res.data.stock_moves_applied; } catch (e) { } delete res.data.stock_moves_applied; }
      applyBatchMap(res && res.data);
      try { if (sentMoves.length && useV2 && window.MIZAN_STOCK_MOVES) window.MIZAN_STOCK_MOVES.remove(sentMoves.map(function (m) { return m.uid; })); } catch (e) { }
      Object.keys(pending).forEach(function (n) {
        var mm = W.idMap && W.idMap[n];
        if (mm) Object.keys(pending[n].removed).forEach(function (id) { delete mm[Number(id)]; });
      });
      Object.keys(built).forEach(function (n) {
        var op = built[n];
        if (!op.itemTable || !op.itemDeletes.length) return;
        var im = W.idMap && W.idMap[op.itemTable];
        if (!im) return;
        var dead = {};
        op.itemDeletes.forEach(function (id) { dead[id] = 1; });
        Object.keys(im).forEach(function (k) { if (dead[im[k]]) delete im[k]; });
      });
      W.lastSyncAt = Date.now();
      W.lastSyncTable = "batch";
      /* 🧱 بناء 243: «رجعت نجاح» مش تصديق أعمى. الرابعة بترجّع خريطة اللي اتكتب
         فعلًا؛ أي سطر متوقع مش في الخريطة = **تخطّي صامت** (زي id متعارض مع شركة
         تانية، ON CONFLICT DO UPDATE بيتخطاه بـ WHERE) ⇒ بنرمي للمسار المباشر
         (fallbackBatch) اللي بيرفع ويسجّل الفشل بالسطر بدل ما السطر يختفي للأبد. */
      var expected = {}, reported = 0, map = res && res.data;
      Object.keys(built).forEach(function (n) {
        (built[n].ops || []).forEach(function (o) {
          (o.rows || []).forEach(function (r) {
            if (!r || r.local_id == null) return;
            var t = o.table || n;
            (expected[t] || (expected[t] = {}))[Number(r.local_id)] = 1;
          });
        });
      });
      if (map && typeof map === "object") {
        Object.keys(map).forEach(function (t) { reported += (map[t] || []).length; });
      }
      if (reported) {
        var got = {};
        Object.keys(map).forEach(function (t) {
          (map[t] || []).forEach(function (r) {
            if (r && r.local_id != null) (got[t] || (got[t] = {}))[Number(r.local_id)] = 1;
          });
        });
        var slipped = null;
        Object.keys(expected).forEach(function (t) {
          Object.keys(expected[t]).forEach(function (lid) {
            if (!slipped && (!got[t] || !got[t][lid])) slipped = t + "#" + lid;
          });
        });
        if (slipped) throw new Error("batch silent skip: " + slipped);
      }
      settleBatch(waiters, {}, true);
    }).catch(function (e) {
      /* وحدة ذرّية: أي فشل (نت/مهلة/رفض السيرفر) = الدفعة كلها ما اتسجّلتش (معاملة واحدة)،
         فكل الجداول ترجع للطابور مع بعض وتتعاد كوحدة. المسار المباشر لكل جدول
         (غير ذرّي) بيفضل بس لـ: دفعة كبيرة، أو دالة الدفعة مش موجودة على السيرفر، أو «تخطّي صامت». */
      var msg = String((e && (e.message || e.details || e.code)) || e || "");
      if (useV2 && /PGRST202|42883|could not find the function/i.test(msg)) W.v2Missing = true;
      var needsDirect = /too large|silent skip|PGRST202|42883|could not find the function|does not exist|404/i.test(msg);
      /* 🧱 بناء 423: رفض دائم ⇒ ما نرجعش الدفعة للطابور (كانت بتلف للأبد). بنفكّها جدول جدول
         مرة واحدة، والجدول اللي يترفض رفض دائم بيتسجّل «مرفوض» وما بيتعادش تلقائيًا. */
      if (isPermanentReject(e)) {
        try { syncFailed("rows_batch", e); } catch (x) { }
        fallbackBatch(pending, built, waiters, e);
        return;
      }
      if ((atomic || chunks.length > 1) && !needsDirect) {
        try { syncFailed("rows_batch", e); } catch (x) { }
        settleBatch(waiters, {}, false);
        return;
      }
      fallbackBatch(pending, built, waiters, e);
    });
  }

  function pushProductRows(ids, removed, rowsOverride) {
    if (W.staleEpochSeen) return Promise.resolve(false);
    return pushSubsetRows("products", ids, removed, rowsOverride);
  }

  function pushAccountRows(ids, removed, rowsOverride) {
    return pushSubsetRows("accounts", ids, removed, rowsOverride);
  }

  function pushRows(name, ids, removed, rowsOverride) {
    /* 🧱 بناء 431: بعد رفض بصمة التفريغ القديمة مفيش أي محاولة رفع تانية من أي مسار. */
    if (W.staleEpochSeen) return Promise.resolve(false);
    if (W.batchRows && batchSupported(name) && DATA.isOnline() && DATA.client()) {
      var local = rowsOverride || (META[name] && META[name].local && META[name].local()) || [];
      var rem = (removed || []).map(Number).filter(function (n) { return n > 0; });
      /* 🧱 بناء 422/109: الحذف الكبير اللي المستخدم عمله بنفسه كان بيتبعت للمزامنة الكاملة،
       وهناك capDeletes/wipeGuard بيرموا قائمة الحذف ويرجّعوا «نجاح» من غير مسح ⇒ الصفوف ترجع
       مع أول سحب (بلاغ: احذف فاتورة، اعمل تحديث، ترجع). الحماية اللي لازم تفضل هي «الجهاز فاضي
       والسحابة مليانة» بس. غير كده بنمسح على دفعات في حدود الحد الآمن. */
    if (rem.length && !local.length) {
      syncFailed(name, new Error("deletes_blocked_local_empty"));
      return Promise.resolve(false);
    }
      return queueRowBatch(name, ids, removed, rowsOverride);
    }
    if (name === "products") return pushProductRows(ids, removed, rowsOverride);
    if (name === "accounts") return pushAccountRows(ids, removed, rowsOverride);
    if (name === "sales") return pushSubsetRows("sales", ids, removed, rowsOverride);
    if (name === "journal_entries") return pushSubsetRows("journal_entries", ids, removed, rowsOverride);
    // 🆕 بناء 235: نفس النمط للجداول اللي كانت بتترفع كاملة مع كل حفظ.
    if (name === "purchases" || name === "sale_returns" || name === "purchase_returns" ||
        name === "customer_txs" || name === "supplier_txs" || name === "vouchers" ||
        name === "treasury") {
      return pushSubsetRows(name, ids, removed, rowsOverride);
    }
    return syncOne(name);
  }

  function syncOne(name) {
    var meta = META[name];
    if (!meta || !DATA.isOnline() || !DATA.client()) return Promise.resolve(null);
    /* 🧱 بناء 243: نفس قاعدة pushSubsetRows — الفشل المسجّل يخص المحاولة دي بس. */
    pushFailedReset(name);
    // 🆕 مهمة 98: الجدول لسه ما اتعملش على السحابة (ترحيل ٣٧ بأمر المالك) ⇒ الرفع مالوش مكان.
    // السجل بيتحفظ محليًا + على الديسك زي ما هو، والعلامة بتتمحي أول ما الجدول يظهر.
    // غير كده (نت مثلاً) المحاولة بتفضل عادية — صمت فشل المزامنة ممنوع (درس build 108).
    if (name === "fixed_assets" && FA_TABLE_MISSING) return Promise.resolve(null);
    if (name === "cashier_shifts" && CS_TABLE_MISSING) return Promise.resolve(null);
    if (name === "car_trips" && CT_TABLE_MISSING) return Promise.resolve(null);
    if (name === "checks" && CH_TABLE_MISSING) return Promise.resolve(null);
    var failed = false;
    function fail(what, err) { failed = true; syncFailed(what, err); }
    var local = meta.local() || [];
    var client = DATA.client();
    // 🧱 بناء 242: القراءة مترقّمة — قرار الحذف والترقيم ما يتبنيش على «أول 1000 سطر».
    return pagedReadAll(name, { select: "id, local_id" }).then(function (rd) {
      reportReadIssue(name, rd);
      if (!rd.ok) return false;
      var have = rd.rows;
      var cloudId = {};                                  // local_id -> uuid الموجود على السحابة
      have.forEach(function (r) { if (r && r.local_id != null) cloudId[Number(r.local_id)] = r.id; });
      var seen = seenIds(name);
      var localIds = local.map(function (r) { return Number(r.id); });
      var drop = [];
      have.forEach(function (r) {
        if (!r || r.local_id == null) return;
        if (localIds.indexOf(Number(r.local_id)) !== -1) return;
        if (seen[r.id]) drop.push(r.local_id);           // (٢) اللي مانشوفوش ما نمسحوش
      });
      var rows = local.map(function (r) {
        var row = meta.toCloud(r);
        var k = Number(r.id);
        if (cloudId[k] != null) row.id = cloudId[k];     // (١) نلبس السطر نفس رقمه السحابي
        else if (W.idMap && W.idMap[name] && W.idMap[name][k]) row.id = W.idMap[name][k];
        return row;
      });
      // حماية إضافية: المحذوف ما يزيدش عن ربع الجدول، والممسوحش لما الجهاز حاله فاضي
      var hadDrop = drop.length;
      if (drop.length && !wipeGuard(name, local.length, have.length)) drop = [];
      if (drop.length && !capDeletes(name, drop.length, have.length)) drop = [];
      /* 🧱 بناء 422/109: الحارس اللي بيمنع الحذف لازم يبان — مش «نجاح» صامت. */
      if (hadDrop && !drop.length) fail(name, new Error("deletes_blocked_by_guard"));
      var chain = Promise.resolve();
      if (drop.length) {
        chain = client.from(name).delete().in("local_id", drop).then(function (d) {
          if (d && d.error) fail(name, d.error);
        });
      }
      if (rows.length) {
        chain = chain.then(function () {
          // 🆕 ترحيل ٣٤: الحكم هو المفتاح الأساسي (id). السطور اللي فقدت local_id على السحابة
          // ما بتتطابقش مع on conflict (org_id, local_id) فتتحول لـ INSERT بيصطدم بـ treasury_pkey
          // (خطأ 23505) ⇒ الدفعة كلها تفشل ⇒ رسالة «رفع «الخزائن» للسحابة مكملش دلوقتي».
          // بـ "id": نفس السطر بيتحدّث وlocal_id المرجّح بيتكتب من جديد (السطر بيقوم بصلح نفسه).
          // ولو حصل تصادم على فهرس تاني (نفس org_id+local_id برقمين مختلفين) نرجع للطريقة القديمة.
          // 🧱 بناء 243: بنفس المنطق لكن مقاوم لسطر واحد بايظ (bisection + تسجيل الفاشل).
          return upsertRowsResilient(client, name, rows, name);
        });
      }
      return chain.then(function () {
        rememberIds(name, rows);
        rows.forEach(function (r) {
          if (name === "journal_entries" && W.jrnDupSkip && W.jrnDupSkip[Number(r.local_id)]) return; // skipped dup: never upload its lines
          if (cloudId[Number(r.local_id)] == null) cloudId[Number(r.local_id)] = r.id;
        });
        return syncItems(name, meta, cloudId);
      }).then(function (itemsSynced) {
        if (!failed && itemsSynced !== false) {
          W.lastSyncAt = Date.now();
          W.lastSyncTable = name;
        }
        return !failed && itemsSynced !== false && !pushFailedCount(name);
      }).catch(function (e) { fail(name, e); return false; });
    });
  }

  // ============ رفع أسطر الأصناف ============
  // هوية السطر = (رقم أبيه السحابي + ترتيبه جوه أبوه). مافيش رقم مركّب مشترك بين فاتورتين.
  function syncItems(name, meta, cloudId) {
    var itemsTable = meta.itemsTable;
    if (!itemsTable) return Promise.resolve(true);
    var client = DATA.client();
    var parentField = meta.itemsParentField || PARENT_OF[itemsTable];
    if (!parentField) return Promise.resolve(true);
    var failed = false;
    function fail(what, err) { failed = true; syncFailed(what, err); }
    var ids = cloudId || {};
    var items = [];
    var emptyUuid = {};   // بناء 260: أب سحابي أسطره المحلية فاضية ⇒ سطورُه على السحابة ما تتمسحش
    (meta.local() || []).forEach(function (p) {
      var pUuid = ids[Number(p.id)];
      if (!pUuid) return;                               // أبوه لسه ما اترفعش → نستنى دورته
      var mapped = meta.itemToCloud(p);
      if (!Array.isArray(mapped)) return;
      if (!mapped.length) emptyUuid[pUuid] = 1;
      mapped.forEach(function (row, idx) {
        if (!row) return;
        row.local_id = Number(p.id) * 1000 + (idx + 1);
        row[parentField] = pUuid;
        row.id = detUuid(itemsTable, row.local_id);
        row._pos = pUuid + ":" + (idx + 1);
        items.push(row);
      });
    });
    // 🧱 بناء 242: أسطر الأصناف أكبر جدول عندنا (فواتير × أسطر) — الترقيم إلزامي هنا بالذات.
    return pagedReadAll(itemsTable, { select: "id, local_id, " + parentField }).then(function (rd) {
      reportReadIssue(itemsTable, rd);
      if (!rd.ok) return false;
      var have = rd.rows;
      // لو السطر ده موجود على السحابة في نفس الأب وبنفس ترتيبه → نستخدم رقمه القديم
      var byPos = {}, claimed = {};
      have.forEach(function (r) {
        if (!r || !r[parentField] || r.local_id == null) return;
        byPos[r[parentField] + ":" + (Number(r.local_id) % 1000)] = r.id;
      });
      items.forEach(function (row) {
        var old = !claimed[row._pos] ? byPos[row._pos] : null;
        if (old) { claimed[row._pos] = 1; row.id = old; }
      });
      var seen = seenIds(itemsTable);
      var keep = {};
      items.forEach(function (r) { keep[r.id] = 1; });
      var drop = [];
      have.forEach(function (r) {
        if (!r || keep[r.id] || !seen[r.id]) return;
        // بناء 260: الأب موجود بس أسطره ما وصلتش للجهاز ده = صفر مسح (مش حذف مستخدم)
        if (r[parentField] && emptyUuid[r[parentField]]) return;
        drop.push(r.id);
      });
      if (drop.length && !wipeGuard(itemsTable, items.length, have.length)) drop = [];
      if (drop.length && !capDeletes(itemsTable, drop.length, have.length)) drop = [];
      var chain = Promise.resolve();
      if (drop.length) {
        chain = client.from(itemsTable).delete().in("id", drop).then(function (d) {
          if (d && d.error) fail(itemsTable, d.error);
        });
      }
      if (items.length) {
        var payload = items.map(function (r) { delete r._pos; return r; });
        chain = chain.then(function () {
          // 🧱 بناء 243: سطر صنف بايظ ما يوقفش الجدول كله — والتسجيل باسم الأب.
          return upsertRowsResilient(client, itemsTable, payload, name, mapItemLidToParent);
        });
      }
      return chain.then(function () { rememberIds(itemsTable, items); return !failed; })
        .catch(function (e) { fail(itemsTable, e); return false; });
    });

  }

  function push(name) {
    var t = syncOne(name);
    return t.catch(function (e) {
      if (isStaleEpochReject(e)) { handleStaleEpoch(e); return false; }
      syncFailed(name, e); return false;
    });
  }

  // تحميل كل الجداول إلى الحالة المحلية
  function loadAll() {
    W.idMap = W.idMap || {};
    // 🆕 بناء 118: تعقّب «اكتمال التنزيل» لكل جدول كبير.
    // أي إعادة حساب لرصيد آجل قبل ما جدول الحركة يوصل بتصفّر رصيدًا حقيقيًا
    // (فاتورة مشتريات آجلة تختفي من مستحقات الموردين في المركز المالي) — فبتتمنع.
    W.loadedTables = {};
    // 🧪 بناء 227: الفحوص كانت fire-and-forget ⇒ سباق محتمل مع أول رفع، وسونار
    // كان بيعتبرها Promises غير معالَجة. بننتظرها كلها قبل أي استخدام لعلامات HAS_*.
    var probes = Promise.all([
      probeProductUnit(), // 🆕 نعرف هل عمود unit موجود على السحابة قبل أول رفع أصناف
      probeProductPrices(), // 🆕 بناء 179: هل عمودان «آخر سعر شراء/المتوسط» موجودين قبل أول رفع أصناف
      probeFixedAssetsTable(), // 🆕 مهمة 98: هل جدول fixed_assets اتعمل على السحابة ولا الترحيل لسه ما اتنفّذش
      probeCashierShiftsTable(), // 🧾 بناء 176: هل جدول cashier_shifts اتعمل (ترحيل ٥٤) ولا لسه
      probeCarTripsTable(), // 🚚 بناء 178: هل جدول car_trips اتعمل (ترحيل ٥٥) ولا لسه
      probeChecksTable(), // 🧾 بناء 190: هل جدول checks اتعمل (ترحيل ٦٢) ولا لسه
      probeVoucherRefs(), // 🆕 بناء 184: هل عمودا وسم السند (ref_type/ref_id) على vouchers موجودان (ترحيل ٥٦) ولا لسه
      probePartyTxReceipt(), // 🆕 بناء 199 (بند #15ب): هل أعمدة مصدر السداد على حركات الأطراف موجودة (ترحيل ٦٣) ولا لسه
      probeInvPaid(), // 🆕 بناء 204 (بند #2): هل أعمدة المدفوع/الآجل/السطور على الفواتير موجودة (ترحيل ٦٥) ولا لسه
      probeCostTotal() // 🆕 هل عمود تكلفة سطر البيع sale_items.cost_total موجود ولا لسه
    ]);
    // 🧱 بناء 248: «الشيكات» كانت بتتقرا في data.js (جوه EAGER) بس المسار ده ما كانش
    // بيسلّمها لـ MIZAN_STATE خالص ⇒ `checks` في app.js بتفضل فاضية وقت الدخول،
    // والترحيل التلقائي اللي بيحصل في نفس اللحظة كان بيرمي سطر الشيك على
    // «1.1.5 مديونيات العملاء» (بيع) أو «2.1.1 مستحقات الموردين» (شراء) بدل
    // «1.2.1 شيكات لدى العملاء» — وده بلاغ الموبايل→اللاب بالحرف.
    // القراية دي مش طلب زيادة: loadEagerAll بترجّع checks في نفس الحزمة اللي بنقراها أصلًا.
    var names = ["customers", "suppliers", "products", "treasury", "accounts",
      "fixed_assets", "cashier_shifts", "car_trips", "checks"];
    var eagerLoad = DATA.loadEagerAll ? DATA.loadEagerAll() : null;
    // 🧱 بناء 242: أي مسار بديل للتنزيل لازم يكون مترقّم هو كمان — الطلب الواحد بيقف عند
    // 1000 سطر وبلا خطأ، فالقراءة الكاملة بطلب واحد كانت بتفقد أي صنف بعدهم للأبد.
    var eagerFallback = eagerLoad || !DATA.readComplete ? null : function (n) {
      return DATA.readComplete(n).then(function (rows) { return [n, rows || []]; },
                                        function () { return [n, []]; });
    };
    return probes.then(function () {
      return eagerLoad || (eagerFallback ? Promise.all(names.map(eagerFallback)) : Promise.resolve(null));
    }).then(function (all) {
      var arr = {};
      if (eagerLoad && all) { names.forEach(function (n) { arr[n] = all[n] || []; }); }
      if (!eagerLoad && all) { all.forEach(function (pair) { arr[pair[0]] = pair[1]; }); }
      names.forEach(function (n) {
        var rows = arr[n] || [];
        var pairs = [];
        rows.forEach(function (r) {
          var loc = META[n].fromCloud(r);
          if (loc && loc.id != null) pairs.push({ loc: loc, raw: r });
          // تسجيل الخريطة local_id -> uuid للسطور الموجودة فعلًا
          if (r.local_id != null) { W.idMap[n] = W.idMap[n] || {}; W.idMap[n][Number(r.local_id)] = r.id; }
        });
        // 🆕 ترحيل ٣٤: سطران الخزنة بنفس الرقم المحلي = نفس الحساب اتكرّر على السحابة.
        // نعرض واحد منهم بس (اللي عليه local_id صريح) — ما نرقمش التاني من جديد،
        // لأن الترقيم الجديد كان بيولّد سطرًا ثالثًا في كل جلسة (ده كان بيت التكرار).
        if (n === "treasury") pairs = dedupeTreasury(pairs, n);
        assignLocalIds(n, pairs.map(function (p) { return p.loc; }));
        W[n] = pairs.map(function (p) { return p.loc; });
        // 🧱 بناء 248: الجدول ده وصل فعلًا ⇒ أي ترحيل/إعادة حساب مبنية عليه بقت مسموحة.
        // قبل كده العلامة دي كانت بتتسجل بس في loadLazyAll (الجداول الكسولة)، فالجداول
        // اللي بتيجي في الحزمة الكاملة — وعلى راسها checks — فضّلت «معلّقة للأبد» وكان
        // الترحيل يقراها فاضية ويختار حساب الطرف بدل حساب الشيك.
        // checks ليها استثناء: لو فحص الجدول قال «ما اتقرتش» ما نقولش «وصلت»، لأن
        // data.js بيرجّع [] على أي زعلة في الجدول الاختياري (فرق بين فاضي وما وصلش).
        if (n !== "checks") W.loadedTables[n] = true;
        else if (CH_TABLE_READY) W.loadedTables.checks = true;
      });
      // 🗑️ الدردشة اتلغت نهائيًا: مفيش فحص لجدول الرسايل، والجدول نفسه اتحذف
      // بترقية ٦٨ — صفر نداء شبكة أو كائن مرتبط بالدردشة عند الدخول.
      return loadLazyAll().then(function () { return true; });
    });
  }

  // 🆕 ترحيل ٣٤: إزالة تكرار أسطر الخزينة عند القراءة.
  // 🧱 بناء 286: كمان بنلمّ «إنستا باي» المكرّر بالاسم (٣ نسخ في شاشة الترحيل) في سطر واحد —
  // بنحتفظ بهوية السطر الأقدم/الصريح، ونجمع الرصيدين في سطر واحد، ونعلّم القادمين منهم
  // في `mergedFromIds` عشان طبقة التطبيق تعيد توجيه أي حركة قديمة عليهم (مفيش فلوس ضايعة).
  // pairs = [{ loc: السطر المحلي, raw: سطر السحابة }] — بنفضّل السطر اللي عليه local_id صريح.
  function dedupeTreasury(pairs, table) {
    var byId = {}, kept = [];
    (pairs || []).forEach(function (p) {
      var k = Number(p.loc.id);
      var prev = byId[k];
      if (!prev) { byId[k] = p; kept.push(p); return; }
      var curExplicit = prev.raw && p.raw && p.raw.local_id != null && prev.raw.local_id == null;
      if (curExplicit) {
        var at = kept.indexOf(prev);
        if (at >= 0) kept[at] = p;
        byId[k] = p;
      }
    });
    if (table === "treasury") {
      var nameKey = function (s) {
        return String(s || "").replace(/[\u064B-\u065F\u0670\u0640\s\-_()]/g, "")
          .replace(/أ/g, "ا").replace(/إ/g, "ا").replace(/آ/g, "ا").replace(/ة/g, "ه").toLowerCase();
      };
      var groups = {}, order = [];
      kept.forEach(function (p) {
        if (!p || !p.loc || p.loc.type !== "instapay") return;
        var k = nameKey(p.loc.name);
        if (!k) return;
        if (!groups[k]) { groups[k] = []; order.push(k); }
        groups[k].push(p);
      });
      order.forEach(function (k) {
        var g = groups[k];
        if (!g || g.length < 2) return;
        var survivor = g.slice().sort(function (a, b) {
          var ae = (a.raw && a.raw.local_id != null) ? 0 : 1;
          var be = (b.raw && b.raw.local_id != null) ? 0 : 1;
          return ae - be || Number(a.loc.id) - Number(b.loc.id);
        })[0];
        var bal = 0, op = 0, gone = [], goneSet = {};
        g.forEach(function (p) {
          bal += Number(p.loc.balance || 0);
          op += Number(p.loc.openingBalance || 0);
          goneSet[p.loc.id] = true;
          if (p !== survivor) gone.push(Number(p.loc.id));
        });
        survivor.loc.balance = Math.round(bal * 100) / 100;
        survivor.loc.openingBalance = Math.round(op * 100) / 100;
        if (gone.length) {
          survivor.loc.mergedFromIds = (survivor.loc.mergedFromIds || []).concat(gone);
        }
        var at = kept.indexOf(survivor);
        kept = kept.filter(function (p) { return !goneSet[p.loc.id]; });
        kept.splice(Math.max(0, at), 0, survivor);
      });
    }
    return kept;
  }

  // 🆕 بناء ٣٥/115: تنقية سجل الحضور عند القراءة.
  // 1) سطران بنفس الرقم المحلي = نفس السطر اتكرّر ⇒ نفضّل اللي عليه local_id صريح (نفس منطق الخزنة).
  // 2) سطران لنفس الموظف في نفس اليوم (جهازان سجّلوا برقمين مختلفين قبل مزامنة بعضهما) ⇒
  //    نبقي رقمهم الأصغر (ثبات) ونلمّ الأوقات الناقصة من التاني — ما نرميش بيانات سجلت فعلًا.
  function dedupeAttendance(pairs) {
    var kept = dedupeTreasury(pairs);
    var map = {}, order = [];
    (kept || []).forEach(function (p) {
      if (!p || p.loc == null) return;
      var k = Number(p.loc.employeeId) + "|" + String(p.loc.date || "").slice(0, 10);
      if (!map[k]) { map[k] = p; order.push(k); return; }
      var cur = map[k];
      var base = Number(cur.loc.id) <= Number(p.loc.id) ? cur : p;
      var rest = base === cur ? p : cur;
      ["checkIn", "checkOut"].forEach(function (f) {
        if (!base.loc[f] && rest.loc[f]) base.loc[f] = rest.loc[f];
      });
      if (base.loc.status === "absent" && rest.loc.status && rest.loc.status !== "absent") {
        base.loc.status = rest.loc.status;
      }
      map[k] = base;
    });
    return order.map(function (k) { return map[k]; });
  }

  function assignLocalIds(table, arr) {
    // السطور بدون رقم محلي (فقط إن وجدت) تُرقّم وتحفظ ترقيمها
    var ids = arr.map(function (r) { return Number(r.id); }).filter(function (x) { return !Number.isNaN(x) && x > 0; });
    var max = ids.length ? Math.max.apply(null, ids) : 0;
    arr.forEach(function (r) {
      if (r.id == null || Number.isNaN(Number(r.id)) || Number(r.id) <= 0) {
        max++;
        r.id = max;
        W.pendingLocalIds = W.pendingLocalIds || {};
        W.pendingLocalIds[table] = W.pendingLocalIds[table] || {};
        W.pendingLocalIds[table][max] = true;
      }
    });
  }

  function loadLazyAll() {
    var lazy = ["sales", "purchases", "supplier_txs", "customer_txs", "vouchers", "journal_entries",
      "sale_returns", "purchase_returns"];
    var tasks = lazy.map(function (n) {
      return DATA.loadLazy(n).then(function (rows) {
        // 🆕 بناء 118: الجدول ده وصلت فعلًا ⇒ إعادة الحساب بقت مسموحة له
        W.loadedTables = W.loadedTables || {}; W.loadedTables[n] = true;
        rememberIds(n, rows);                            // عشان الحارس يعرف الجهاز ده شاف إيه
        if (n === "journal_entries") {
          W.loadedTables["journal_lines"] = true;
          return DATA.loadLazy("journal_lines").then(function (lines) {
            rememberIds("journal_lines", lines);
            W.journalEntries = (rows || []).map(function (r) { return META.journal_entries.fromCloud(r); });
            // إلحاق الأسطر +جامع المجاميع — بناء 260: نفس `attachJournalLines` اللي بيسحب
            // بيه «تحديث من السحابة»، فمستحيل المسارين يختلفوا (كان كل قيد بيبان «0.00»
            // بعد إعادة التشغيل لو المجموع اتعمل في مكان واحد بس).
            var byEntry = {};
            (lines || []).forEach(function (l) { byEntry[l.entry_id] = byEntry[l.entry_id] || []; byEntry[l.entry_id].push(l); });
            attachJournalLines(W.journalEntries, byEntry, "journal_entries");
            return;
          });
        }
        var out = (rows || []).map(function (r) { return META[n].fromCloud(r); }).filter(function (x) { return x.id != null; });
        W[n] = out;
      });
    });
    return Promise.all(tasks).then(function () {
      // إلحاق الأصناف بالفواتير والمرتجعات — بالرقم السحابي الحقيقي للأب (مش مشتق)
      return Promise.all(["sales", "purchases", "sale_returns", "purchase_returns"].map(function (n) {
        var itemsTable = META[n].itemsTable;
        var parentField = PARENT_OF[itemsTable];
        return DATA.loadLazy(itemsTable).then(function (rows) {
          rememberIds(itemsTable, rows);
          var arr = W[n] || [];
          var byParent = {};
          (rows || []).forEach(function (r) {
            var parentId = r[parentField];
            byParent[parentId] = byParent[parentId] || [];
            byParent[parentId].push(r);
          });
          arr.forEach(function (doc) {
            var pid = (W.idMap[n] || {})[Number(doc.id)] || detUuid(n, doc.id);
            bySorted(byParent[pid] || []).forEach(function (it) {
              doc.items.push(META[n].itemFromCloud(it));
            });
          });
        }).catch(function (e) { syncFailed(itemsTable, e); });
      }));
    });
  }

  // ترتيب أسطر الصنف زي ما هي في الفاتورة الأصلية (الأقدم الأول)

  // 🧱 بناء 134 + 260: إجمالي القيد (مدين/دائن) **مش عمود** في `journal_entries` — بيطلع من
  // أسطر القيد نفسها. المسارين اللي بينزّلوا القيود لازم يمرّوا من هنا، لأن أي واحد فيهم
  // يلحق السطور تحت اسم تاني (`items`) بيدي قيد صحيح البيان وبالمدين/الدائن **صفر** على
  // الجهاز اللي سحب — و«كشف حساب الحسابات» يقول «لا توجد حركات على هذا الحساب» لنفس السبب.
  // الناحية دي قراءة بس: مافيش أي كتابة على السحابة.
  function sumJournalTotals(en) {
    var d = 0, c = 0;
    (en.lines || []).forEach(function (l) { d += Number(l.debit) || 0; c += Number(l.credit) || 0; });
    en.debit = Math.round(d * 100) / 100;
    en.credit = Math.round(c * 100) / 100;
    return en;
  }
  // `byEntry` = أسطر مفتّحة بالمفتاح السحابي للأب (uuid) — نفس الشكل اللي بيرجّعه `PARENT_OF`.
  function attachJournalLines(entries, byEntry, name) {
    (entries || []).forEach(function (en) {
      if (!en) return;
      // 🧱 بناء 470: صف بلا local_id على السحابة بيتربط بأسطره بمعرّف السحابة الأصلي (cloudId).
      var pid = en.cloudId || (W.idMap[name] || {})[Number(en.id)] || detUuid(name, Number(en.id));
      en.lines = [];
      bySorted((byEntry || {})[pid] || []).forEach(function (l) {
        en.lines.push(META[name].itemFromCloud(l));
      });
      sumJournalTotals(en);
    });
    return entries;
  }

  // 📥 بناء 243: سحب جدول كسول (فواتير/حركات) بأسطره التابعة لدمجه فوراً دون إعادة تشغيل
  function pullLazyTable(name, opts) {
    var meta = META[name];
    if (!meta || !DATA.isOnline() || !DATA.client() || !DATA.loadLazy) return Promise.resolve(null);
    // 🛡 L1: opts.from (نافذة زمنية) ⇒ الفواتير القديمة بره النافذة ما بتتسحبش — الكامل عند full pull
    return DATA.loadLazy(name, opts || undefined).then(function (rows) {
      rememberIds(name, rows);
      // 🧱 بناء 286: سحب الخزينة لازم يمرّ على نفس منقي التكرار بتاع الدخول،
      // وإلا «تحديث من السحابة» يرجّع ٣ إنستا في نفس الجلسة بعد ما اتصلحوا.
      var pairs = (rows || []).map(function (r) { return { loc: meta.fromCloud(r), raw: r }; })
        .filter(function (p) { return p && p.loc && p.loc.id != null; });
      if (name === "treasury") pairs = dedupeTreasury(pairs, name);
      var mapped = pairs.map(function (p) { return p.loc; });
      if (!meta.itemsTable) return mapped;
      var itemsTable = meta.itemsTable;
      var parentField = meta.itemsParentField || PARENT_OF[itemsTable];
      if (!parentField) return mapped;
      // 🛡 L1: سحب نافذي ⇒ أسطر فواتير النافذة بس (in على معرّفات الأب) مش جدول الأسطر كله
      var itemsP = (opts && opts.from)
        ? (function () {
            var winIds = mapped.map(function (doc) { return (W.idMap[name] || {})[Number(doc.id)] || detUuid(name, doc.id); }).filter(Boolean);
            if (!winIds.length) return Promise.resolve([]);
            return DATA.loadLazyIn(itemsTable, parentField, winIds);
          })()
        : DATA.loadLazy(itemsTable);
      return itemsP.then(function (itemRows) {
        rememberIds(itemsTable, itemRows);
        var byParent = {};
        (itemRows || []).forEach(function (ir) {
          var pid = ir[parentField];
          byParent[pid] = byParent[pid] || [];
          byParent[pid].push(ir);
        });
        if (name === "journal_entries") {
          // بناء 260: أسطر القيد تدخل `lines` (مش `items`) والمجاميع تتحسب — مسار السحب
          // بقى زي مسار الدخول بالحرف.
          attachJournalLines(mapped, byParent, "journal_entries");
          return mapped;
        }
        mapped.forEach(function (doc) {
          doc.items = [];
          var pid = (W.idMap[name] || {})[Number(doc.id)] || detUuid(name, doc.id);
          bySorted(byParent[pid] || []).forEach(function (it) {
            doc.items.push(meta.itemFromCloud(it));
          });
        });
        return mapped;
      }).catch(function (e) {
        console.warn("pullLazyTable items error:", itemsTable, e);
        return mapped;
      });
    }).catch(function (e) {
      console.warn("pullLazyTable error:", name, e);
      return null;
    });
  }

  function bySorted(rows) {
    return rows.slice().sort(function (a, b) {
      return (Number(a.local_id) % 1000) - (Number(b.local_id) % 1000);
    });
  }

  // 🔢 تسلسل أرقام الفواتير لكل شركة (على السحابة) — الدوال مشتقة org من التوكن (current_org())
  function _sb() { return (DATA.client && DATA.client()) || null; }
  function _online() { return !!(DATA.isOnline && DATA.isOnline()) && !!_sb(); }

  function bumpInvoiceSeq(kind, value) {
    if (!_online()) return Promise.resolve();
    return Promise.resolve(_sb().rpc("mizan_bump_invoice_seq", { p_kind: String(kind), p_value: Number(value) || 0 }))
      .then(function (r) { if (r && r.error) console.warn("bumpInvoiceSeq", r.error.message); })
      .catch(function (e) { console.warn("bumpInvoiceSeq", e && e.message); });
  }
  function getInvoiceSeq() {
    if (!_online()) return Promise.resolve(null);
    return Promise.resolve(_sb().rpc("mizan_get_invoice_seq"))
      .then(function (r) {
        if (r && r.error) { console.warn("getInvoiceSeq", r.error.message); return null; }
        var out = {}; (r.data || []).forEach(function (row) { out[row.kind] = Number(row.last_value) || 0; });
        return out;
      }).catch(function () { return null; });
  }
  function nextInvoiceNo(kind) {
    if (!_online()) return Promise.resolve(null);
    return Promise.resolve(_sb().rpc("mizan_next_invoice_no", { p_kind: String(kind) }))
      .then(function (r) {
        if (r && r.error) { console.warn("nextInvoiceNo", r.error.message); return null; }
        return Number(r.data) || null;
      }).catch(function () { return null; });
  }

  // 🛡 بناء 119: الرصيد الافتتاحي للخزينة — كتابة مباشرة لسطره هو فقط، ثم قراءة للتأكيد.
  // ليه دالة مستقلة؟ لأن الرفع الجماعي (syncOne) بيبعت الجدول كامل من لقطة الجهاز،
  // فأي جهاز تاني لسه ماسك رقم قديم كان بيرجع يكتبه فوق تعديل المستخدم
  // (شكوى المالك: يخلي البنك صفر → «تم الحفظ» → يرجع 50,000).
  // بنستخدم نفس هوية السطر (detUuid + local_id + org_id) عشان upsert يحدّث سطره هو
  // وما ينشأش سطر تاني، وبعدين بنقري العمود من السحابة نفسها: لو المرجّع غير الرقم
  // ⇒ ok:false والواجهة ترجّع القيمة القديمة وتقول للمستخدم بصراحة (ممنوع «تم الحفظ» كاذبة).
  function setTreasuryOpening(row, value) {
    if (!_online()) return Promise.resolve({ ok: true, skipped: true });
    if (!row || !DATA.orgId()) return Promise.resolve({ ok: false, error: "لا يوجد حساب متصل بالسحابة" });
    var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var amt = Math.round((Number(value) || 0) * 100) / 100;
    /* 🧱 بناء 432: الكتابة بقت من نفس مسار المزامنة اللي كل تعديلات الخزينة بتمشي عليه
       (mizan_sync_batch) بدل upsert مباشر على REST كان بيرجع صفر سطور بدون أي خطأ —
       يعني الرصيد الافتتاحي كان بيتقال «اتحفظ» ومايتحفظش. البصمة __openingSync هي اللي
       بتخلي العمود يتبعت، والسيرفر بيحدّثه هو بس. */
    var prevOpening = Number(row.openingBalance) || 0;
    row.openingBalance = amt;
    var flagged = Object.assign({}, row, { __openingSync: true });
    /* 🧱 بناء 434: نقرا الـ uuid الحقيقي للسطر من السحابة قبل الكتابة، عشان التحديث يروح
       على السطر الموجود مش على سطر جديد بنفس الرقم المحلي. */
    var resolveCloudId = Promise.resolve(_sb().from("treasury").select("id, local_id")
      .eq("org_id", DATA.orgId()).eq("local_id", Number(row.id)).limit(1))
      .then(function (s) {
        var r0 = (s && s.data && s.data[0]) || null;
        if (r0 && r0.id) flagged.__cloudId = r0.id;
        return null;
      })
      .catch(function () { return null; });
    return resolveCloudId.then(function () { return pushRows("treasury", [row.id], [], [flagged]); })
      .then(function (ok) {
        if (ok === false) {
          row.openingBalance = prevOpening;
          return { ok: false, error: "السحابة ما استقبلتش الرصيد الافتتاحي — جرّب تاني" };
        }
        /* 🧱 بناء 433: التحقق من القراءة كان بيسأل السحابة قبل ما الدفعة تتحرك فعلًا،
           فيطلع «السحابة رجّعت كذا بدل كذا» على كتابة ناجحة — إنذار كاذب أسوأ من مفيش فحص.
           بنستنى الدفعة تستقر: نعيد القراءة كام مرة بفاصل قصير، والنتيجة الأخيرة هي الحكم. */
        var readBack = function (tries) {
          return Promise.resolve(_sb().from("treasury")
            .select("local_id, opening_balance")
            .eq("org_id", DATA.orgId()).eq("local_id", Number(row.id)))
            .then(function (s) {
              if (s && s.error) return { ok: false, error: (s.error.message || String(s.error)) };
              var rows = (s && s.data) || [];
              if (!rows.length) {
                if (tries > 0) return wait(400).then(function () { return readBack(tries - 1); });
                return { ok: false, error: "السحابة ما رجّعتش السطر" };
              }
              var got = Number(rows[0].opening_balance);
              if (Math.abs(got - amt) > 0.001) {
                if (tries > 0) return wait(400).then(function () { return readBack(tries - 1); });
                row.openingBalance = got;
                return { ok: false, error: "السحابة رجّعت " + got + " بدل " + amt };
              }
              return { ok: true, value: amt };
            });
        };
        return readBack(5);
      })
      .catch(function (e) { return { ok: false, error: (e && e.message) || String(e) }; });
  }

  /* 🧱 بناء 241 (جذر باگ «فواتير الموبايل موصلتش للاب توب»): «السحابة فيها أرقام إيه فعلًا».
   * العلة المقاسة: الطابور المحلي (makeRowPusher) كان بيمسح نفسه عند كل إقلاع وكل دمج —
   * `rowPushersInit()` بتاخد البصمة من **القائمة المحلية** فتعتبر أي صف «مرفوع وخلاص»، حتى لو
   * الرفعة فشلت أو التطبيق اتقفل قبل ما تدوق. فالصف بيضل على الجهاز ده ظاهر للمستخدم، ومافيش
   * حد بيعيد طلبه تاني أبدًا ⇒ بقية الأجهزة ما تشوفوشش خالص.
   * من هنا: مقارنة **بواقع السحابة** (قراءة local_id بس، محصورة على شركة الجلسة ومترقّمة
   * في بناء 242) هي اللي بتكشف الناقص — وبتجبّلي الصفوف اللي ضاعت قبل كده من غير أي كتابة مننا.
   * أي زعلة (نت/صرحية/جدول مش موجود) = null ⇒ «مافيش دليل» والطابور ما يتلمسش (fail-safe). */
  function listLocalIds(name) {
    var meta = META[name];
    if (!meta || !meta.local || !DATA.isOnline() || !DATA.client()) return Promise.resolve(null);
    // 🧱 بناء 242: مترقّمة بالظبط. قبل كده كانت «أول 1000» ⇒ كل صنف بعدهم كان بيبان
    // ما وصلش للطابور كل 5 دقايق للأبد (شريط «271 تعديل» المقيس على الأصناف 1269).
    return pagedReadAll(name, { select: "local_id" }).then(function (rd) {
      reportReadIssue(name, rd);
      if (!rd.ok) return null;                          // «مافيش دليل» ⇒ الطابور ما يتلمسش
      var have = {};
      rd.rows.forEach(function (r) { if (r && r.local_id != null) have[Number(r.local_id)] = 1; });
      return have;
    });
  }

  /* ================= 💊 ميزان فارما — جسر جداول الصيدلية =================
     الجداول الثلاثة (pharma_product_meta / pharma_batches / pharma_dispenses)
     معرّفها المحلي نصّي في الدفعات والصرف، فما تدخلش في مسار detUuid/pushSubsetRows
     اللي بيفترض أرقام. ليها مسار مباشر مستقل: قراءة كاملة مقصورة على الشركة،
     ورفع/حذف بـ (org_id, local_id). العزل كله وراء RLS الموجود في ترقية ٧٣. */
  var PHARMA_TABLES = ["pharma_product_meta", "pharma_batches", "pharma_dispenses"];
  function pharmaOnline() {
    return !!(DATA && typeof DATA.isOnline === "function" && DATA.isOnline() &&
      typeof DATA.client === "function" && DATA.client());
  }
  function pharmaDate(v) {
    var s = String(v == null ? "" : v).trim();
    return s ? s.slice(0, 10) : null;
  }
  function pharmaPull() {
    if (!pharmaOnline() || !DATA.orgId()) return Promise.resolve(null);
    return Promise.all(PHARMA_TABLES.map(function (t) {
      return DATA.readComplete(t, { select: "*", order: [["created_at", true], ["local_id", true]] });
    })).then(function (parts) {
      return { meta: parts[0] || [], batches: parts[1] || [], dispenses: parts[2] || [] };
    }).catch(function (e) {
      console.warn("pharma pull failed", e);
      return null;
    });
  }
  function pharmaUpsert(table, row) {
    if (PHARMA_TABLES.indexOf(table) < 0) return Promise.resolve({ error: new Error("bad pharma table") });
    if (!pharmaOnline() || !DATA.orgId()) return Promise.resolve({ skipped: true });
    var payload = Object.assign({}, row || {});
    if (!payload.org_id) payload.org_id = DATA.orgId();
    if (payload.deleted === undefined) payload.deleted = false;
    // حدّد معرّف الصف الموجود قبل الرفع — من غير كده كل تعديل على دفعة يولّد uuid جديد
    // ويبدّل المفتاح الأساسي، فأي رابط قديم بالصف ينكسر.
    return DATA.client().from(table).select("id")
      .eq("org_id", DATA.orgId()).eq("local_id", payload.local_id)
      .maybeSingle()
      .then(function (found) {
        if (found && found.data && found.data.id) payload.id = found.data.id;
        else delete payload.id;   // صف جديد: القاعدة تولّد uuid
        return DATA.client().from(table).upsert(payload, { onConflict: "org_id,local_id" });
      })
      .then(function (r) {
        if (r.error) console.warn("pharma upsert " + table, r.error);
        return r;
      })
      .catch(function (e) { console.warn("pharma upsert " + table, e); return { error: e }; });
  }
  function pharmaRemove(table, localId) {
    if (PHARMA_TABLES.indexOf(table) < 0) return Promise.resolve({ error: new Error("bad pharma table") });
    if (!pharmaOnline() || !DATA.orgId() || localId == null) return Promise.resolve({ skipped: true });
    return DATA.client().from(table).delete()
      .eq("org_id", DATA.orgId()).eq("local_id", String(localId))
      .then(function (r) {
        if (r.error) console.warn("pharma delete " + table, r.error);
        return r;
      })
      .catch(function (e) { console.warn("pharma delete " + table, e); return { error: e }; });
  }


  /* بناء 466: قراءة واحدة لكل الأرقام المحلية على السحابة (بدل ~20 طلب + preflight لكل
     جدول في كل مصالحة). نفس دلالة listLocalIds: فشل كامل = null ⇒ الطابور ما يتلمسش.
     أي جدول مش رجع في الرد (مش موجود/مش متاح) مش بيتحسب — صاحبه يقرأ بنفسه زي الأول. */
  function listLocalIdsBulk(names) {
    if (!DATA.isOnline() || !DATA.client()) return Promise.resolve(null);
    var o = cloudOrgId();
    if (!o) return Promise.resolve(null);
    var list = (names || []).filter(function (n) { return typeof n === "string" && /^[a-z][a-z0-9_]*$/.test(n); });
    if (!list.length) return Promise.resolve(null);
    var sb = _sb();
    if (!sb || typeof sb.rpc !== "function") return Promise.resolve(null);
    return sb.rpc("mizan_local_ids", { p_org: o, p_tables: list }).then(function (r) {
      if (!r || r.error || !r.data || typeof r.data !== "object") return null;
      var out = {};
      Object.keys(r.data).forEach(function (k) {
        var arr = r.data[k];
        if (!Array.isArray(arr)) return;
        var have = {};
        arr.forEach(function (id) { if (id != null) have[Number(id)] = 1; });
        out[k] = have;
      });
      return Object.keys(out).length ? out : null;
    }).catch(function () { return null; });
  }

  window.CLOUD = {
    pharmaPull: pharmaPull,
    pharmaUpsert: pharmaUpsert,
    pharmaRemove: pharmaRemove,
    push: push,
    setTreasuryOpening: setTreasuryOpening,
    pushRows: pushRows,
    unitBegin: unitBegin,
    unitEnd: unitEnd,
    listLocalIds: listLocalIds,
    listLocalIdsBulk: listLocalIdsBulk,
    useBatchRows: useBatchRows,
    loadAll: loadAll,
    pullLazyTable: pullLazyTable,
    clientExport: clientExport,
    // 🧱 بناء 248: «جدول الشيكات مش موجود على السحابة خالص» — علامة **ثابتة** (42P01/PGRST205
    // بس، مش زعلة نت). app.js بيستخدمها علشان ميستناش للأبد: لو الجدول مالوش وجود فـ
    // «الشيكات لسه بتنزل» حالة مستحيلة ⇒ يرجع للسلوك القديم بدل ما القيد ما يتكتبش خالص.
    checksTableMissing: function () { return CH_TABLE_MISSING === true; },
    detUuid: detUuid,
    bumpInvoiceSeq: bumpInvoiceSeq,
    getInvoiceSeq: getInvoiceSeq,
    nextInvoiceNo: nextInvoiceNo,
    state: W,
    META: META,
    // 🛡 دفعة 317/dup: app.js يوصّل تسجيل التخطي لقناة الحمايات الهادئة.
    setJournalRefAudit: function (fn) { if (typeof fn === "function") W.journalRefAudit = fn; },
    needsSeed: function () {
      return Object.keys(W.pendingLocalIds || {}).length > 0;
    },
    /* 🧱 بناء 423: السطور المرفوضة رفضًا دائمًا من السحابة — للعرض والمسح بعد التصليح. */
    syncRejected: syncRejectList,
    clearSyncReject: syncRejectClear,
    clearAllSyncReject: syncRejectClearAll
  };
  try {
    window.MIZAN_SYNC_REJECT = {
      list: syncRejectList,
      clear: syncRejectClear,
      clearAll: syncRejectClearAll,
      prune: syncRejectPrune,
      isPermanent: isPermanentReject
    };
  } catch (e) { }
})();