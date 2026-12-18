/* توافق مع WebView القديم في أجهزة TV Box: إضافة الدوال الحديثة الناقصة فقط */
(function () {
  'use strict';
  if (window.NodeList && !NodeList.prototype.forEach) NodeList.prototype.forEach = Array.prototype.forEach;
  var EP = window.Element && Element.prototype;
  if (EP) {
    if (!EP.matches) EP.matches = EP.msMatchesSelector || EP.webkitMatchesSelector;
    if (!EP.closest) EP.closest = function (sel) {
      var el = this;
      while (el && el.nodeType === 1) { if (el.matches(sel)) return el; el = el.parentElement || el.parentNode; }
      return null;
    };
    if (!EP.remove) EP.remove = function () { if (this.parentNode) this.parentNode.removeChild(this); };
  }
  // fetch عبر XMLHttpRequest إن لم يكن مدعوماً
  if (!window.fetch && window.Promise) {
    window.fetch = function (url, opts) {
      return new Promise(function (resolve, reject) {
        var x = new XMLHttpRequest();
        x.open((opts && opts.method) || 'GET', url, true);
        x.timeout = 20000;
        x.onload = function () {
          var body = x.responseText;
          resolve({ ok: x.status >= 200 && x.status < 300, status: x.status,
                    text: function () { return Promise.resolve(body); },
                    json: function () { return Promise.resolve(JSON.parse(body)); } });
        };
        x.onerror = x.ontimeout = function () { reject(new TypeError('Network request failed')); };
        if (opts && opts.signal) opts.signal.onabort = function () { x.abort(); };
        x.send();
      });
    };
  }
})();
