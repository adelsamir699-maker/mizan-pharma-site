

/* export to desktop (item 7) */
(function () {
  try {
    function wire() {
      var b = document.getElementById('btnExportDesk');
      if (!b) return;
      b.onclick = function () {
        var keys = {}, n = 0;
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (k && k.indexOf('mizan') === 0 && k !== 'mizan_import_once_v1') { keys[k] = localStorage.getItem(k); n++; }
        }
        if (!n) { alert('no data in this browser to export'); return; }
        var obj = { kind: 'mizan-export', v: 1, at: new Date().toISOString(), count: n, keys: keys };
        var blob = new Blob([JSON.stringify(obj)], { type: 'application/json' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = 'mizan-export-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      };
    }
    if (document.readyState !== 'loading') setTimeout(wire, 1500);
    else document.addEventListener('DOMContentLoaded', function () { setTimeout(wire, 1500); });
  } catch (e) { }
})();
