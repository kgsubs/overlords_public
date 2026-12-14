'use strict';
// Loaded before the page draws: applies a saved light/dark choice so the page never flashes the other mode.
// No choice saved: the page follows the device setting.
(function () {
  try {
    var t = localStorage.getItem('overlords-theme');
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  } catch (e) { /* storage blocked: follow the device */ }
})();
