// GetTab's background service worker.
//
// Gmail accounts (js/google-widget.js) asks Gmail's inbox feed which email is signed in at
// /u/0, /u/1, … until a number isn't signed in. Requests made here never trigger an HTTP Basic
// auth prompt in the new tab.
const NO_SIGNIN_BOX = {
  id: 1,
  priority: 1,
  action: { type: 'modifyHeaders', responseHeaders: [{ header: 'www-authenticate', operation: 'remove' }] },
  condition: { urlFilter: '|https://mail.google.com/mail/u/*/feed/atom', resourceTypes: ['xmlhttprequest', 'other'] },
};
try {
  chrome.declarativeNetRequest?.updateSessionRules({ removeRuleIds: [1], addRules: [NO_SIGNIN_BOX] }).catch(() => {});
} catch { /* not supported: the background request alone already avoids the box */ }

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

async function readGmailSlot(u) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(`https://mail.google.com/mail/u/${u}/feed/atom`, { credentials: 'include', redirect: 'manual', cache: 'no-store', signal: ctrl.signal });
    if (r.type === 'opaqueredirect' || !r.ok) return null;
    const xml = await r.text();
    const email = ((xml.match(/<title>([^<]*)<\/title>/) || [])[1]?.match(EMAIL) || xml.match(EMAIL) || [])[0];
    return email ? { index: u, email } : null;
  } catch {
    return { error: true };
  } finally {
    clearTimeout(t);
  }
}

async function findSpotifyTab(preferredId) {
  const tabs = await chrome.tabs.query({ url: 'https://open.spotify.com/*' });
  if (!tabs.length) return null;
  if (preferredId) {
    const match = tabs.find((t) => t.id === preferredId);
    if (match) return match;
  }
  return tabs.find((t) => t.audible) || tabs.find((t) => t.active) || tabs[0];
}

async function querySpotifyTab(tab, payload) {
  try {
    return await chrome.tabs.sendMessage(tab.id, payload);
  } catch {
    // Tab was probably already open before GetTab was installed/reloaded: inject on demand.
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['js/spotify-content.js'] });
      return await chrome.tabs.sendMessage(tab.id, payload);
    } catch {
      return null;
    }
  }
}

async function getSpotifyState(preferredId) {
  const tab = await findSpotifyTab(preferredId);
  if (!tab) return { open: false };
  const res = await querySpotifyTab(tab, { type: 'spotify-state' });
  if (!res) {
    const parts = (tab.title || '').split(' • ');
    return {
      open: true,
      tabId: tab.id,
      hasTrack: parts.length >= 2,
      title: parts.length >= 2 ? parts[0].trim() : 'Spotify Web Player',
      artist: parts.length >= 2 ? parts.slice(1).join(' • ').trim() : 'Open Spotify tab detected',
      art: '',
      playing: !!tab.audible,
    };
  }
  return { ...res, open: true, tabId: tab.id };
}

async function cmdSpotify(cmd, preferredId) {
  const tab = await findSpotifyTab(preferredId);
  if (!tab) return { open: false };
  const res = await querySpotifyTab(tab, { type: 'spotify-cmd', cmd });
  return res ? { ...res, open: true, tabId: tab.id } : await getSpotifyState(tab.id);
}

async function focusSpotifyTab(preferredId) {
  const tab = await findSpotifyTab(preferredId);
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    return { focused: true };
  }
  await chrome.tabs.create({ url: 'https://open.spotify.com/' });
  return { created: true };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (msg?.type === 'gmail-slot' && !sender.tab?.url?.startsWith('http')) {
    readGmailSlot(Number(msg.u) | 0).then(reply);
    return true;
  }
  if (msg?.type === 'spotify-get') {
    getSpotifyState(msg.tabId).then(reply);
    return true;
  }
  if (msg?.type === 'spotify-cmd') {
    cmdSpotify(msg.cmd, msg.tabId).then(reply);
    return true;
  }
  if (msg?.type === 'spotify-focus') {
    focusSpotifyTab(msg.tabId).then(reply);
    return true;
  }
  return false;
});
