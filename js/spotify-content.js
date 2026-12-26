// Spotify Web Player content script for GetTab: reads current track & playback state and controls playback.
(() => {
  if (window.__getTabSpotify) return;
  window.__getTabSpotify = true;

  const q = (s) => document.querySelector(s);
  const qa = (s) => [...document.querySelectorAll(s)];

  function readState() {
    const widget = q('[data-testid="now-playing-widget"]');
    const titleEl = q('[data-testid="context-item-info-title"] a, [data-testid="context-item-info-title"], [data-testid="now-playing-widget"] a[data-testid="context-item-link"]');
    const artistEls = qa('[data-testid="context-item-info-subtitles"] a, [data-testid="context-item-info-artist"]');
    const subEl = q('[data-testid="context-item-info-subtitles"]');
    const artEl = q('[data-testid="now-playing-widget"] img[data-testid="cover-art-image"], img[data-testid="cover-art-image"], [data-testid="now-playing-widget"] img');
    const playBtn = q('button[data-testid="control-button-playpause"]');
    const posEl = q('[data-testid="playback-position"]');
    const durEl = q('[data-testid="playback-duration"]');

    const ms = navigator.mediaSession;
    const meta = ms?.metadata;

    let title = titleEl?.textContent?.trim() || meta?.title || '';
    let artist = artistEls.length
      ? artistEls.map((a) => a.textContent.trim()).filter(Boolean).join(', ')
      : (subEl?.textContent?.trim() || meta?.artist || '');
    const art = artEl?.src || meta?.artwork?.[0]?.src || '';

    if (!title && document.title && !/^Spotify/i.test(document.title)) {
      const parts = document.title.split(' • ');
      if (parts.length >= 2) {
        title = parts[0].trim();
        if (!artist) artist = parts.slice(1).join(' • ').trim();
      }
    }

    const label = (playBtn?.getAttribute('aria-label') || '').toLowerCase();
    const playing = label.includes('pause') || ms?.playbackState === 'playing';

    return {
      open: true,
      hasTrack: !!title,
      title: title || (widget ? 'Nothing playing' : 'Spotify Web Player'),
      artist: artist || (title ? 'Spotify' : 'Play a track on open.spotify.com'),
      art,
      playing,
      position: posEl?.textContent?.trim() || '',
      duration: durEl?.textContent?.trim() || '',
    };
  }

  function runCmd(cmd) {
    const map = {
      playpause: 'button[data-testid="control-button-playpause"]',
      next: 'button[data-testid="control-button-skip-forward"]',
      prev: 'button[data-testid="control-button-skip-back"]',
    };
    const btn = q(map[cmd]);
    if (btn) btn.click();
    return new Promise((resolve) => {
      setTimeout(() => resolve(readState()), 160);
    });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === 'spotify-state') {
      reply(readState());
      return false;
    }
    if (msg?.type === 'spotify-cmd') {
      runCmd(msg.cmd).then(reply);
      return true;
    }
    return false;
  });

  // Notify open GetTab pages when track or playback button changes.
  let timer = null;
  let lastKey = '';
  const push = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const st = readState();
      const key = `${st.title}|${st.artist}|${st.playing}|${st.art}`;
      if (key === lastKey) return;
      lastKey = key;
      chrome.runtime.sendMessage({ type: 'spotify-updated', state: st }).catch(() => {});
    }, 220);
  };
  const mo = new MutationObserver(push);
  mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label', 'src'] });
})();
