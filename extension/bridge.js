// Той самий код, що й для Tampermonkey (unihub-sync.user.js), працює й
// тут: цей файл дає йому сховище та «вкладку», тільки невидиму.
//
// Збирач сам відкриває сторінки UniHub у вкладених вікнах. Там скрипт
// запускатися не повинен — тоді GM просто не з'являється.
(function () {
  const parents = Array.from(location.ancestorOrigins || []);
  const ours = parents.length === 1 && parents[0] === new URL(chrome.runtime.getURL('')).origin;
  if (window !== window.top && !ours) return;

  globalThis.GM = {
    quiet: true,
    getValue: async (k, d) => {
      const v = (await chrome.storage.local.get(k))[k];
      return v === undefined ? d : v;
    },
    setValue: (k, v) => chrome.storage.local.set({ [k]: v }),
    deleteValue: (k) => chrome.storage.local.remove(k),
    openInTab: async () => {
      const r = await chrome.runtime.sendMessage({ do: 'open' });
      if (!r || !r.ok) throw new Error('offscreen');
      return { close: () => chrome.runtime.sendMessage({ do: 'close' }).catch(() => {}) };
    }
  };
})();
