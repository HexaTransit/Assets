// Safety net, loaded as a classic script: if the editor's modules cannot load or start (a content
// blocker matching a file name, an out-of-date cache, a network filter), say so instead of leaving
// the page on "Loading…" forever.
(function () {
  var started = false;
  window.addEventListener('assets-editor-started', function () { started = true; });

  function fail(message) {
    if (started) return;
    var app = document.getElementById('app');
    if (!app) return;
    app.textContent = '';
    var title = document.createElement('p');
    title.className = 'err';
    title.textContent = message;
    var help = document.createElement('p');
    help.className = 'hint';
    help.textContent = 'Usual causes: a browser extension (ad or tracker blocker) or a network filter blocking one of the '
      + 'editor\'s files, or out-of-date scripts in the cache. Reload with Ctrl+Shift+R (Cmd+Shift+R on macOS), '
      + 'or disable the blockers for this site, then try again.';
    app.appendChild(title);
    app.appendChild(help);
  }

  var module = document.querySelector('script[type="module"]');
  if (module) module.addEventListener('error', function () { fail('The editor could not load all of its files.'); });
  window.addEventListener('error', function (e) {
    if (e.filename && /\/editor\//.test(e.filename)) fail('The editor failed to start: ' + e.message);
  });
  setTimeout(function () { fail('The editor is taking too long to start.'); }, 10000);
})();
