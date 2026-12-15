'use strict';
// #gui boot (spec §11.2 rule 2, S25-L2): the FIRST script on the page. It reads the launch fragment once and clears it with
// history.replaceState before any other script runs, so the token is in no history entry, no Referer and no server log.
// The two values stay in this closure until app.js takes them once (takeLaunch deletes itself); nothing is stored.
(function () {
  // #gui-prefs (G-PRF-01): the first frame. The theme comes from the same-origin cache when it holds one, else the OS
  // colour scheme, always through this fixed table (a stored string is never written to the page). The shell is held
  // hidden (styles.css html[data-boot="hold"]) until app.js has applied the kernel's preferences from the auth
  // result, so the first painted shell has the chosen theme. It is shown after BOOT_HOLD_MS whatever happens.
  // The setup page (a `#setup=` launch) has no preferences and keeps the page's static Day theme: nothing is held.
  if (/^#setup=/.test(location.hash)) return;
  var BOOT_HOLD_MS = 800;
  var root = document.documentElement;
  var cached = null;
  var dark = false;
  try {
    cached = localStorage.getItem('gnomon.gui.theme');
  } catch (e) {
    cached = null;
  }
  try {
    dark = matchMedia('(prefers-color-scheme: dark)').matches;
  } catch (e) {
    dark = false;
  }
  root.setAttribute('data-theme', cached === 'day' ? 'day' : cached === 'night' ? 'night' : dark ? 'night' : 'day');
  root.setAttribute('data-boot', 'hold');
  setTimeout(function () {
    root.removeAttribute('data-boot');
  }, BOOT_HOLD_MS);
})();
(function () {
  var raw = location.hash;
  if (raw) history.replaceState(null, '', location.pathname + location.search);
  var taken = false;
  Object.defineProperty(globalThis, 'gnomonTakeLaunch', {
    configurable: true,
    enumerable: false,
    value: function () {
      if (taken) return '';
      taken = true;
      delete globalThis.gnomonTakeLaunch;
      var v = raw;
      raw = '';
      return v;
    },
  });
})();
