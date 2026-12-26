// На невидимій сторінці браузер не додає дані входу до WebSocket, а до
// звичайних запитів додає. UniHub тримає зв'язок саме через WebSocket і
// вважав би, що ніхто не ввійшов. Без нього він сам переходить на звичайні
// запити. У звичайних вкладках UniHub нічого не змінюється.
(() => {
  const parents = location.ancestorOrigins;
  if (parents.length && parents[parents.length - 1].startsWith('chrome-extension://')) delete window.WebSocket;
})();
