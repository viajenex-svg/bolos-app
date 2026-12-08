/* Tema claro/escuro do painel — roda antes da página pintar (sem flash) */
(function () {
  'use strict';

  var KEY = 'sc-admin-theme';
  var root = document.documentElement;
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var saved = null;

  try { saved = localStorage.getItem(KEY); } catch (e) {}

  function systemTheme() { return mq && mq.matches ? 'dark' : 'light'; }

  function apply(theme) {
    root.setAttribute('data-theme', theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#17120E' : '#F2EBE2');
  }

  function animate() {
    root.classList.add('theme-anim');
    setTimeout(function () { root.classList.remove('theme-anim'); }, 380);
  }

  var initial = saved === 'dark' || saved === 'light' ? saved : systemTheme();
  apply(initial);
  if (saved === 'dark' || saved === 'light') root.setAttribute('data-theme-lock', '1');

  /* se o aparelho troca de tema e o usuário nunca escolheu, acompanha */
  if (mq && mq.addEventListener) {
    mq.addEventListener('change', function () {
      if (!root.getAttribute('data-theme-lock')) apply(systemTheme());
    });
  }

  window.PainelTheme = {
    get: function () { return root.getAttribute('data-theme') || 'light'; },
    set: function (theme) {
      apply(theme);
      try { localStorage.setItem(KEY, theme); } catch (e) {}
      root.setAttribute('data-theme-lock', '1');
      animate();
    },
    toggle: function () { this.set(this.get() === 'dark' ? 'light' : 'dark'); },
    system: systemTheme
  };
})();
