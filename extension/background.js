// Тримає невидиму сторінку розширення (offscreen), усередині якої
// відкривається UniHub. Вкладок при цьому не з'являється.
//
// UniHub забороняє вбудовувати себе в чужі сторінки. Для невидимої
// сторінки цю заборону знімаємо — і лише для неї: tabIds [-1] означає
// «запит не з вкладки», тож звичайні вкладки захищені, як і були.
const RULE = {
  id: 1,
  priority: 1,
  action: {
    type: 'modifyHeaders',
    responseHeaders: [
      { header: 'x-frame-options', operation: 'remove' },
      { header: 'content-security-policy', operation: 'remove' }
    ]
  },
  condition: { urlFilter: '||unihub.kart.edu.ua/', resourceTypes: ['sub_frame'], tabIds: [-1] }
};

async function close() {
  if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
}

async function open() {
  await close();
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [RULE.id], addRules: [RULE] });
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['DOM_SCRAPING'],
    justification: 'Прочитати власні оцінки студента зі сторінки UniHub, не відкриваючи вкладку.'
  });
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (!m || (m.do !== 'open' && m.do !== 'close')) return;
  (m.do === 'open' ? open() : close()).then(() => reply({ ok: true }), () => reply({ ok: false }));
  return true;
});
