const state = {
  url: 'http://127.0.0.1:3847',
  token: '',
  connected: false,
  ws: null,
  guilds: [],
  activeGuildId: '',
  logs: [],
  overview: null,
  commands: [],
  members: [],
  players: [],
  discoverShelves: [],
  likedSongs: JSON.parse(localStorage.getItem('victus_liked_songs') || '[]'),
  fsMode: 'album',
  lyricsCacheKey: '',
  lyricsLoading: false,
  renderedLyricsKey: '',
  lastActiveLyricIdx: -1,
  lyricsOffsetMs: Number(localStorage.getItem('victus_lyrics_offset_ms') || '0'),
  parsedLyrics: [],
  plainLyrics: '',
  liveVolume: 80,
  volumeDragging: false,
  localPositionMs: 0,
  lastTickAt: Date.now(),
};

const VIEW_LABELS = {
  overview: 'Workspace / Overview',
  music: 'Workspace / Music Studio',
  liked: 'Workspace / Liked Songs',
  servers: 'Workspace / Servers',
  announce: 'Discord Controls / Messages & DMs',
  events: 'Discord Controls / Polls & Giveaways',
  moderation: 'Discord Controls / Moderation & Config',
  leaderboard: 'Discord Controls / Leaderboard & Boss',
  economy: 'Discord Controls / Economy & Commands',
  ai: 'Discord Controls / Support & AI',
  console: 'System / Live Logs',
  connection: 'System / Connection',
};

const $ = (id) => document.getElementById(id);

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDuration(ms) {
  if (!ms || ms < 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatUptime(ms) {
  if (!ms) return '0m';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m ${s}s`;
}

function switchView(viewName) {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.querySelectorAll('.view').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${viewName}`);
  });
  $('breadcrumbText').textContent = VIEW_LABELS[viewName] || `Workspace / ${viewName}`;
  $('appSidebar')?.classList.remove('open');
  $('sidebarBackdrop')?.classList.remove('open');

  if (viewName === 'liked') renderLikedSongs();
  if (!state.connected) return;
  if (viewName === 'servers') loadServers();
  if (viewName === 'music') {
    loadMusic();
    loadDiscoverShelves();
  }
  if (viewName === 'moderation') {
    loadGuildSettings();
    loadMembers();
    loadAllSecurityConfigs();
  }
  if (viewName === 'announce') loadMembers();
  if (viewName === 'economy') loadCommands();
  if (viewName === 'leaderboard') loadLeaderboard();
}

function setFeedback(id, msg, isError = false) {
  const el = $(id);
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle('error', isError);
}

async function api(path, options = {}) {
  const base = state.url.replace(/\/+$/, '');
  const res = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${state.token}`,
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function applyBotTheme(serviceName = '', botTag = '', botId = '') {
  const isKyotrix =
    serviceName === 'kyotrix-bot-dashboard-bridge' ||
    /kyotrix/i.test(String(botTag || '')) ||
    String(botId || '') === '1580956367219593446';

  document.body.classList.toggle('theme-kyotrix', isKyotrix);

  const logoImg = $('brandLogoImg');
  const kyotrixBadge = $('brandLogoKyotrix');
  const sideImg = $('sidebarBotAvatar');
  const sideKyotrix = $('sidebarKyotrixAvatar');
  const brandName = $('brandNameText');
  const ovTitle = $('overviewTitle');
  const ovSub = $('overviewSubtitle');
  const metaTheme = document.querySelector('meta[name="theme-color"]');

  if (logoImg) logoImg.style.display = isKyotrix ? 'none' : '';
  if (kyotrixBadge) kyotrixBadge.style.display = isKyotrix ? 'inline-flex' : 'none';
  if (sideImg) sideImg.style.display = isKyotrix ? 'none' : '';
  if (sideKyotrix) sideKyotrix.style.display = isKyotrix ? 'inline-flex' : 'none';
  if (brandName) brandName.textContent = isKyotrix ? 'Kyotrix Bot' : 'Victus Cloud';
  if (ovTitle) ovTitle.textContent = isKyotrix ? 'Kyotrix Command Center' : 'Bot Command Center';
  if (ovSub) {
    ovSub.textContent = isKyotrix
      ? 'Control Kyotrix Shoukaku audio, MongoDB moderation, antinuke, tickets, and server automation.'
      : 'Control Discord music, servers, polls, giveaways, moderation, and Victus AI from one place.';
  }
  if (metaTheme) metaTheme.setAttribute('content', isKyotrix ? '#0E0E11' : '#FFFFFF');
  document.title = isKyotrix ? 'Kyotrix Bot — Command Center' : 'Victus Cloud — Bot Command Center';

  const navHeadingControls = $('navHeadingControls');
  if (navHeadingControls) navHeadingControls.textContent = isKyotrix ? 'Kyotrix Modules' : 'Discord Controls';
  document.querySelectorAll('[data-label-victus][data-label-kyotrix]').forEach((el) => {
    el.textContent = isKyotrix ? el.dataset.labelKyotrix : el.dataset.labelVictus;
  });
}

function setConnectionStatus(connected, pingMs = 0, botTag = 'Victus Bot') {
  state.connected = connected;
  $('sidebarBotTag').textContent = connected ? botTag : 'Victus Bot';
  $('sidebarDot').classList.toggle('online', connected);
  $('sidebarConnText').textContent = connected ? `Connected · ${pingMs}ms` : 'Disconnected';
  const hp = $('healthPill');
  hp.classList.toggle('online', connected);
  $('healthPillText').textContent = connected ? `Connected · ${pingMs}ms` : 'Offline';
}

function isLiked(track) {
  if (!track?.title) return false;
  return state.likedSongs.some((t) => (track.uri && t.uri === track.uri) || t.title === track.title);
}

function toggleLike(track) {
  if (!track?.title) return;
  const idx = state.likedSongs.findIndex((t) => (track.uri && t.uri === track.uri) || t.title === track.title);
  if (idx >= 0) {
    state.likedSongs.splice(idx, 1);
  } else {
    state.likedSongs.unshift({
      title: track.title,
      author: track.author || 'Unknown',
      duration: track.duration || 0,
      uri: track.uri || track.title,
      artworkUrl: track.artworkUrl || null,
    });
    if (state.likedSongs.length > 50) state.likedSongs.pop();
  }
  localStorage.setItem('victus_liked_songs', JSON.stringify(state.likedSongs));
  renderQuickPicks();
  renderLikedSongs();
  syncPlayerWidgets();
}

function getActivePlayer() {
  return state.players.find((p) => p.guildId === state.activeGuildId) || state.players[0] || null;
}

function syncPlayerWidgets() {
  const p = getActivePlayer();
  const track = p?.track || null;
  const playing = Boolean(p && p.playing && !p.paused);

  // Top Dynamic Island Pill
  $('islandMiniTitle').textContent = track ? track.title : 'No song playing';
  $('islandMiniArt').innerHTML = track?.artworkUrl ? `<img src="${escapeHtml(track.artworkUrl)}" alt="" />` : '♪';
  $('islandToggleBtn').classList.toggle('is-playing', playing);
  $('islandWave').classList.toggle('active', playing);
  const expWave = document.querySelector('#islandDropdown .island-wave');
  if (expWave) expWave.classList.toggle('active', playing);
  const heroWave = document.querySelector('#musicHeroIsland .island-wave');
  if (heroWave) heroWave.classList.toggle('active', playing);

  if (p && !state.volumeDragging) {
    state.liveVolume = Number(p.volume ?? 80);
  }

  // Expanded Island + Music Studio Hero Island + Bottom Player Bar
  const titleText = track ? track.title : 'No Track Playing';
  const subText = track ? `${track.author} · ${p.voiceChannelName}` : 'Pick a song in Music Studio';
  const artHtml = track?.artworkUrl ? `<img src="${escapeHtml(track.artworkUrl)}" alt="" />` : '♪';
  const dur = track?.duration || 0;
  const pos = Math.min(dur || 0, state.localPositionMs || p?.position || 0);
  const pct = dur > 0 ? Math.min(100, Math.round((pos / dur) * 100)) : 0;
  const playGlyph = playing ? '❚❚' : '▶';
  const liked = track && isLiked(track);

  $('islandExpTitle').textContent = titleText;
  $('islandExpArtist').textContent = subText;
  $('islandExpArt').innerHTML = artHtml;
  $('islandElapsed').textContent = formatDuration(pos);
  $('islandRemain').textContent = dur > 0 ? `-${formatDuration(Math.max(0, dur - pos))}` : '0:00';
  $('islandProgFill').style.width = `${pct}%`;
  $('islandPlayBtn').textContent = playGlyph;
  $('islandStarBtn').textContent = liked ? '★' : '☆';

  $('heroTrackTitle').textContent = titleText;
  $('heroTrackArtist').textContent = subText;
  $('heroArtWrap').innerHTML = artHtml;
  $('heroElapsed').textContent = formatDuration(pos);
  $('heroRemain').textContent = dur > 0 ? `-${formatDuration(Math.max(0, dur - pos))}` : '0:00';
  $('heroProgFill').style.width = `${pct}%`;
  $('heroPlayBtn').textContent = playGlyph;
  $('heroStarBtn').textContent = liked ? '★' : '☆';

  $('bpTitle').textContent = titleText;
  $('bpArtist').textContent = subText;
  $('bpArtWrap').innerHTML = artHtml;
  $('bpElapsed').textContent = formatDuration(pos);
  $('bpDuration').textContent = formatDuration(dur);
  $('bpProgFill').style.width = `${pct}%`;
  $('bpPlayBtn').textContent = playGlyph;
  $('bpLikeBtn').textContent = liked ? '♥' : '♡';

  // Fullscreen Player Sync
  $('fsVoiceTag').textContent = p ? `Victus Music · ${p.guildName} (${p.voiceChannelName})` : 'Victus Music · Idle';
  $('fsTitle').textContent = titleText;
  $('fsArtist').textContent = track ? track.author : 'Pick a track in Music Studio';
  $('fsCoverBox').innerHTML = artHtml;
  $('fsElapsed').textContent = formatDuration(pos);
  $('fsDuration').textContent = formatDuration(dur);
  $('fsProgFill').style.width = `${pct}%`;
  $('fsPlayBtn').textContent = playGlyph;
  $('fsLikeBtn').textContent = liked ? '♥' : '♡';

  if (track && state.connected && state.lyricsCacheKey !== `${track.title}::${track.author}`) {
    fetchLyricsForTrack(track);
  }
  renderFsLyrics(pos);
  renderFsQueue(p);

  if (!state.volumeDragging) {
    const volStr = String(Math.round(state.liveVolume));
    if ($('bpVolumeSlider')) $('bpVolumeSlider').value = volStr;
    if ($('fsVolumeSlider')) $('fsVolumeSlider').value = volStr;
    if ($('fsVolumePct')) $('fsVolumePct').textContent = `${volStr}%`;
  }
}

function parseLrc(lrc) {
  const out = [];
  const timeTagRe = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  const wordTagRe = /<(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?>\s*([^<]+)/g;

  for (const line of String(lrc || '').split(/\r?\n/)) {
    const tags = [...line.matchAll(timeTagRe)];
    if (!tags.length) continue;
    const rawBody = line.replace(timeTagRe, '').trim();
    if (!rawBody) continue;

    // Check for enhanced LRC <mm:ss.xx> word timestamps
    const wordMatches = [...rawBody.matchAll(wordTagRe)];
    for (const m of tags) {
      const lineTimeMs = Number(m[1]) * 60_000 + Number(m[2]) * 1000 + (m[3] ? Number(m[3].padEnd(3, '0')) : 0);
      if (wordMatches.length) {
        const words = wordMatches
          .map((wm) => ({
            timeMs: Number(wm[1]) * 60_000 + Number(wm[2]) * 1000 + (wm[3] ? Number(wm[3].padEnd(3, '0')) : 0),
            text: wm[4].trim(),
          }))
          .filter((w) => w.text);
        if (words.length) {
          out.push({ timeMs: lineTimeMs, text: words.map((w) => w.text).join(' '), words });
          continue;
        }
      }
      const cleanText = rawBody.replace(/<\d{1,2}:\d{2}(?:\.\d{1,3})?>/g, '').trim();
      if (cleanText) {
        out.push({ timeMs: lineTimeMs, text: cleanText, words: null });
      }
    }
  }

  out.sort((a, b) => a.timeMs - b.timeMs);

  // Compute proportional word timings for standard line-level LRC
  for (let i = 0; i < out.length; i++) {
    const line = out[i];
    if (line.words && line.words.length) continue;
    const nextTime = out[i + 1]?.timeMs;
    const lineDur = nextTime ? Math.min(Math.max(900, nextTime - line.timeMs), 8500) : 4200;
    const tokens = line.text.split(/\s+/).filter(Boolean);
    const totalWeight = tokens.reduce((acc, w) => acc + Math.max(2, w.length), 0) || 1;
    let cursorMs = line.timeMs;
    line.words = tokens.map((tok) => {
      const wStart = cursorMs;
      cursorMs += (Math.max(2, tok.length) / totalWeight) * lineDur;
      return { timeMs: wStart, text: tok };
    });
  }

  return out;
}

async function fetchLyricsForTrack(track, force = false) {
  if (!track?.title) return;
  const key = `${track.title}::${track.author}`;
  if (!force && state.lyricsCacheKey === key) return;
  if (!state.connected) return;

  state.lyricsCacheKey = key;
  state.renderedLyricsKey = '';
  state.lastActiveLyricIdx = -1;
  state.lyricsLoading = true;
  state.parsedLyrics = [];
  state.plainLyrics = '';
  renderFsLyrics(state.localPositionMs);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7500);
  try {
    const durParam = track.duration ? `&duration=${encodeURIComponent(track.duration)}` : '';
    const data = await api(
      `/api/music/lyrics?title=${encodeURIComponent(track.title)}&artist=${encodeURIComponent(track.author || '')}${durParam}`,
      { signal: controller.signal }
    );
    if (state.lyricsCacheKey !== key) return;
    state.parsedLyrics = parseLrc(data.syncedLyrics);
    state.plainLyrics = data.plainLyrics || '';
  } catch {
    if (state.lyricsCacheKey !== key) return;
    state.parsedLyrics = [];
    state.plainLyrics = '';
  } finally {
    clearTimeout(timer);
    if (state.lyricsCacheKey === key) {
      state.lyricsLoading = false;
      renderFsLyrics(state.localPositionMs);
    }
  }
}

function renderFsLyrics(posMs) {
  const box = $('fsLyricsBox');
  if (!box) return;
  const activeTrack = getActivePlayer()?.track;

  if (!activeTrack) {
    state.renderedLyricsKey = '';
    box.innerHTML = '<p class="fs-lyric-line active">Lyrics will appear here when a song is playing.</p>';
    return;
  }

  if (state.lyricsLoading) {
    state.renderedLyricsKey = '';
    box.innerHTML = `<p class="fs-lyric-line active">Searching synced lyrics for ${escapeHtml(activeTrack.title)}...</p>`;
    return;
  }

  if (state.parsedLyrics.length) {
    const effectivePosMs = posMs + (state.lyricsOffsetMs || 0);
    let activeIdx = 0;
    for (let i = 0; i < state.parsedLyrics.length; i++) {
      if (effectivePosMs >= state.parsedLyrics[i].timeMs) activeIdx = i;
      else break;
    }

    if ($('fsLyricsSourceBadge')) $('fsLyricsSourceBadge').textContent = 'Synced Lyrics';
    if (state.renderedLyricsKey !== state.lyricsCacheKey) {
      state.renderedLyricsKey = state.lyricsCacheKey;
      state.lastActiveLyricIdx = -1;
      box.innerHTML = state.parsedLyrics
        .map((l, i) => {
          const wordsHtml = (l.words || [{ text: l.text }])
            .map((w, wi) => `<span class="fs-word" data-word-idx="${wi}">${escapeHtml(w.text)}</span>`)
            .join(' ');
          return `<p class="fs-lyric-line" data-lyric-idx="${i}" data-time-ms="${l.timeMs}">${wordsHtml}</p>`;
        })
        .join('');
      box.querySelectorAll('.fs-lyric-line[data-time-ms]').forEach((el) => {
        el.addEventListener('click', () => {
          const ms = Math.max(0, Number(el.dataset.timeMs || 0) - (state.lyricsOffsetMs || 0));
          state.localPositionMs = ms;
          controlPlayer('seek', { positionMs: ms });
        });
      });
    }

    const lines = box.querySelectorAll('.fs-lyric-line[data-lyric-idx]');
    if (state.lastActiveLyricIdx !== activeIdx) {
      state.lastActiveLyricIdx = activeIdx;
      lines.forEach((el, idx) => {
        el.classList.toggle('active', idx === activeIdx);
        el.classList.toggle('past', idx < activeIdx);
        if (idx !== activeIdx) {
          el.querySelectorAll('.fs-word').forEach((w) => {
            w.classList.remove('done', 'current');
          });
        }
      });
      const activeEl = lines[activeIdx];
      if (activeEl && $('fsBody')?.classList.contains('mode-lyrics')) {
        activeEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }

    // Word-by-word highlight inside the active line
    const activeLineData = state.parsedLyrics[activeIdx];
    const activeEl = lines[activeIdx];
    if (activeLineData?.words?.length && activeEl) {
      let currentWordIdx = 0;
      for (let wi = 0; wi < activeLineData.words.length; wi++) {
        if (effectivePosMs >= activeLineData.words[wi].timeMs) currentWordIdx = wi;
        else break;
      }
      activeEl.querySelectorAll('.fs-word').forEach((wEl, wi) => {
        wEl.classList.toggle('done', wi < currentWordIdx);
        wEl.classList.toggle('current', wi === currentWordIdx);
      });
    }
  } else if (state.plainLyrics) {
    if ($('fsLyricsSourceBadge')) $('fsLyricsSourceBadge').textContent = 'Plain Lyrics';
    if (state.renderedLyricsKey !== state.lyricsCacheKey) {
      state.renderedLyricsKey = state.lyricsCacheKey;
      box.innerHTML = state.plainLyrics
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => `<p class="fs-lyric-line active" style="font-size:19px;opacity:0.88;cursor:default">${escapeHtml(line)}</p>`)
        .join('');
    }
  } else {
    if ($('fsLyricsSourceBadge')) $('fsLyricsSourceBadge').textContent = 'Lyrics';
    state.renderedLyricsKey = '';
    box.innerHTML = `
      <p class="fs-lyric-line active" style="font-size:20px;cursor:default">No lyrics found for “${escapeHtml(activeTrack.title)}”.</p>
      <div style="margin-top:8px"><button class="fs-win-btn" id="retryLyricsBtn">↻ Retry Lyrics Lookup</button></div>
    `;
    const retryBtn = $('retryLyricsBtn');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => fetchLyricsForTrack(activeTrack, true));
    }
  }
}

function renderFsQueue(p) {
  const box = $('fsQueueBox');
  if (!box) return;
  if (!p?.queue?.length) {
    box.innerHTML = '<p class="fs-lyric-line active" style="font-size:16px">Queue is empty. Search or click a mix card to add tracks.</p>';
    return;
  }
  box.innerHTML = p.queue.map((q) => `
    <div class="fs-queue-item">
      <div><strong>${escapeHtml(q.title)}</strong><div class="mono-xs">${escapeHtml(q.author)} · ${formatDuration(q.duration)}</div></div>
      <button class="fs-win-btn" data-fs-rem="${q.index}">Remove</button>
    </div>
  `).join('');
  box.querySelectorAll('[data-fs-rem]').forEach((b) => {
    b.addEventListener('click', () => controlPlayer('remove', { index: Number(b.dataset.fsRem) }));
  });
}

function renderOverview(ov) {
  if (!ov) return;
  state.overview = ov;
  state.players = ov.integrations?.activePlayers || [];
  const ap = getActivePlayer();
  state.localPositionMs = ap?.position || 0;
  state.lastTickAt = Date.now();
  setConnectionStatus(state.connected, ov.gateway.pingMs, ov.bot.tag);

  $('kpiGuilds').textContent = String(ov.gateway.guildsCount);
  $('kpiCommandsSub').textContent = `${ov.gateway.commandsCount} commands loaded`;
  $('kpiMembers').textContent = ov.gateway.membersCount.toLocaleString();
  $('kpiUptimeSub').textContent = `Uptime: ${formatUptime(ov.gateway.uptimeMs)}`;

  const nodes = ov.integrations.lavalinkNodes || [];
  const upNodes = nodes.filter((n) => n.connected).length;
  $('kpiNodes').textContent = upNodes > 0 ? 'Online' : 'Offline';
  $('kpiPlayersSub').textContent = `${state.players.length} active player(s)`;

  $('kpiPing').textContent = `${ov.gateway.pingMs} ms`;
  $('kpiBotSub').textContent = state.url.replace(/^https?:\/\//, '');

  $('aiMetaLine').textContent = `AI Enabled: ${ov.integrations?.aiEnabled ? 'Yes' : 'No'} · Model: ${ov.integrations?.aiModel || 'None'} · Provider: ${ov.integrations?.aiProvider || '—'}`;
  $('econXpMsg').textContent = String(ov.economy?.xpPerMessage ?? 15);
  $('econXpVoice').textContent = String(ov.economy?.xpPerVoiceMinute ?? 10);
  $('econCoinsLvl').textContent = String(ov.economy?.coinsPerLevel ?? 100);
  $('econRep').textContent = ov.economy?.reputationEnabled ? 'Enabled' : 'Disabled';

  updateKyotrixBento(ov, upNodes);

  syncPlayerWidgets();
  if ($('view-music').classList.contains('active')) {
    renderQueueList();
  }
}

function updateKyotrixBento(ov, upNodes) {
  if (!document.body.classList.contains('theme-kyotrix')) return;
  if (!Array.isArray(state.pingHistory)) state.pingHistory = [];
  const ping = Math.max(10, Number(ov.gateway?.pingMs || 0));
  state.pingHistory.push(ping);
  if (state.pingHistory.length > 10) state.pingHistory.shift();

  const pts = state.pingHistory.length >= 2 ? state.pingHistory : [ping, ping + 12, Math.max(10, ping - 8), ping];
  const maxP = Math.max(...pts, 120);
  const stepX = 420 / Math.max(1, pts.length - 1);
  const coords = pts.map((v, i) => [Math.round(i * stepX), Math.round(92 - (v / maxP) * 62)]);
  const lineD = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
  const pulseLine = $('kyoPulseLine');
  const pulseArea = $('kyoPulseArea');
  if (pulseLine) pulseLine.setAttribute('d', lineD);
  if (pulseArea) pulseArea.setAttribute('d', `${lineD} L420,112 L0,112 Z`);

  const kpiStep = 120 / Math.max(1, pts.length - 1);
  const kpiCoords = pts.map((v, i) => [Math.round(i * kpiStep), Math.round(28 - (v / maxP) * 20)]);
  const kpiD = kpiCoords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
  if ($('kyoPingLine')) $('kyoPingLine').setAttribute('d', kpiD);
  if ($('kyoPingArea')) $('kyoPingArea').setAttribute('d', `${kpiD} L120,34 L0,34 Z`);

  const score = upNodes > 0 ? 96 : 74;
  const arc = $('kyoDonutArc');
  if (arc) arc.setAttribute('stroke-dashoffset', String((238.76 * (1 - score / 100)).toFixed(1)));
  if ($('kyoScoreVal')) $('kyoScoreVal').textContent = `${score}%`;
  if ($('kyoCmdRatio')) $('kyoCmdRatio').textContent = `${ov.gateway?.commandsCount || 0} cmds`;
  if ($('kyoSegNode')) $('kyoSegNode').textContent = upNodes > 0 ? 'Online' : 'Offline';
  if ($('kyoSegNodeBar')) $('kyoSegNodeBar').style.width = upNodes > 0 ? '94%' : '22%';
  if ($('kyoSegPlayers')) $('kyoSegPlayers').textContent = String(state.players.length);
  if ($('kyoSegPlayerBar')) $('kyoSegPlayerBar').style.width = `${Math.min(100, Math.max(18, state.players.length * 35))}%`;
}

function renderLogs() {
  for (const box of [$('overviewTerminal'), $('fullTerminal')]) {
    if (!box) continue;
    box.innerHTML = '';
    const slice = state.logs.slice(-120);
    if (!slice.length) {
      box.innerHTML = '<div class="log-entry muted">No log entries yet...</div>';
      continue;
    }
    for (const entry of slice) {
      const div = document.createElement('div');
      const lvl = (entry.level || 'INFO').toLowerCase();
      div.className = `log-entry ${lvl.includes('err') ? 'error' : lvl.includes('warn') ? 'warn' : ''}`;
      div.textContent = `[${entry.timestamp}] ${entry.level.padEnd(5)} ${entry.message}`;
      box.appendChild(div);
    }
    box.scrollTop = box.scrollHeight;
  }
}

function populateGuilds(guilds) {
  state.guilds = guilds;
  const switcher = $('guildSwitcher');
  switcher.innerHTML = '';
  if (!guilds.length) {
    switcher.innerHTML = '<option value="">No guilds</option>';
    return;
  }
  for (const g of guilds) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = `${g.name} (${g.memberCount})`;
    switcher.appendChild(opt);
  }
  if (!state.activeGuildId || !guilds.some((g) => g.id === state.activeGuildId)) {
    state.activeGuildId = guilds[0].id;
  }
  switcher.value = state.activeGuildId;
  populateChannelSelects();
}

function populateChannelSelects() {
  const guild = state.guilds.find((g) => g.id === state.activeGuildId);
  const channels = guild?.channels || [];
  const textChannels = channels.filter((c) => c.type === 0 || c.type === 5);
  const voiceChannels = channels.filter((c) => c.type === 2 || c.type === 13);

  for (const sel of [
    $('announceChannelSelect'),
    $('musicTextSelect'),
    $('pollChannelSelect'),
    $('giveawayChannelSelect'),
    $('settingAiChannelSelect'),
    $('settingSuggestionChannelSelect'),
    $('amLogChannelSelect'),
    $('tkPanelChannelSelect'),
    $('tkArchiveChannelSelect'),
    $('tkLogChannelSelect'),
    $('wlChannelSelect'),
    $('alChannelSelect'),
    $('lvlChannelSelect'),
    $('wnChannelSelect'),
  ]) {
    if (!sel) continue;
    const allowNone = !['announceChannelSelect', 'musicTextSelect', 'pollChannelSelect', 'giveawayChannelSelect'].includes(sel.id);
    sel.innerHTML = allowNone ? '<option value="">(None)</option>' : '';
    for (const ch of textChannels) {
      const opt = document.createElement('option');
      opt.value = ch.id;
      opt.textContent = `#${ch.name}`;
      sel.appendChild(opt);
    }
  }

  const catSel = $('tkParentCategorySelect');
  if (catSel) {
    catSel.innerHTML = '<option value="">(None)</option>';
    for (const cat of guild?.categories || []) {
      const opt = document.createElement('option');
      opt.value = cat.id;
      opt.textContent = cat.name;
      catSel.appendChild(opt);
    }
  }

  const vSel = $('musicVoiceSelect');
  if (vSel) {
    vSel.innerHTML = voiceChannels.length ? '' : '<option value="">No voice channels found</option>';
    for (const vc of voiceChannels) {
      const opt = document.createElement('option');
      opt.value = vc.id;
      opt.textContent = vc.name;
      vSel.appendChild(opt);
    }
  }
}

async function connectToBot() {
  let rawUrl = $('connUrlInput').value.trim().replace(/\/+$/, '');
  if (rawUrl && !/^https?:\/\//i.test(rawUrl)) {
    rawUrl = `http://${rawUrl}`;
  }
  $('connUrlInput').value = rawUrl;
  state.url = rawUrl;
  state.token = $('connTokenInput').value.trim();

  if (!state.url) {
    setFeedback('connFeedback', 'Enter your Bot Bridge URL (e.g. http://192.168.1.10:3847).', true);
    return;
  }
  if (!state.token) {
    setFeedback('connFeedback', 'Enter your API Bearer Token first.', true);
    return;
  }

  try {
    await window.victusDesktop.saveConfig({ url: state.url, token: state.token });
  } catch {}
  setFeedback('connFeedback', 'Connecting...');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const [health, ov, gData, logData] = await Promise.all([
      api('/api/health', { signal: controller.signal }).catch(() => ({})),
      api('/api/overview', { signal: controller.signal }),
      api('/api/guilds', { signal: controller.signal }),
      api('/api/logs', { signal: controller.signal }),
    ]);
    state.logs = logData.logs || [];
    document.body.classList.remove('not-connected');
    applyBotTheme(health?.service || '', ov.bot?.tag || '', ov.bot?.id || '');
    setConnectionStatus(true, ov.gateway.pingMs, ov.bot.tag);
    renderOverview(ov);
    populateGuilds(gData.guilds || []);
    renderLogs();
    openWebSocket();
    loadMembers().catch(() => {});
    loadDiscoverShelves().catch(() => {});
    setFeedback('connFeedback', `Connected to ${ov.bot.tag}!`);
    if ($('view-connection').classList.contains('active')) {
      switchView('overview');
    }
  } catch (err) {
    setConnectionStatus(false);
    const msg =
      err.name === 'AbortError'
        ? 'Timed out — check that DASHBOARD_HOST=0.0.0.0 is set on the bot and port 3847 is reachable.'
        : err.message;
    setFeedback('connFeedback', msg, true);
  } finally {
    clearTimeout(timer);
  }
}

function openWebSocket() {
  if (state.ws) {
    try {
      state.ws.onclose = null;
      state.ws.onerror = null;
      state.ws.close();
    } catch {}
    state.ws = null;
  }
  const wsUrl = state.url.replace(/^http/i, 'ws').replace(/\/+$/, '') + `/ws?token=${encodeURIComponent(state.token)}`;
  const ws = new WebSocket(wsUrl);
  state.ws = ws;

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'init') {
        if (Array.isArray(msg.logs)) {
          state.logs = msg.logs;
          renderLogs();
        }
        if (msg.overview) renderOverview(msg.overview);
      } else if (msg.type === 'log' && msg.entry) {
        state.logs.push(msg.entry);
        if (state.logs.length > 250) state.logs.shift();
        renderLogs();
      } else if (msg.type === 'telemetry' && msg.overview) {
        renderOverview(msg.overview);
      }
    } catch {}
  };

  ws.onclose = () => {
    if (state.ws !== ws) return;
    if (state.connected) setConnectionStatus(false);
  };
}

// ── Music Studio & Dynamic Island ───────────────────────────────────────────
function renderQuickPicks() {
  const box = $('quickPicksContainer');
  if (!box) return;
  const source = state.likedSongs.length
    ? state.likedSongs.slice(0, 6)
    : (state.discoverShelves[0]?.tracks || []).slice(0, 4);

  if (!source.length) {
    box.innerHTML = '<p class="muted-label">Like a few songs (★ / ♥) and they will show up here for one-click playback.</p>';
    return;
  }
  box.innerHTML = '';
  for (const tr of source.slice(0, 4)) {
    const btn = document.createElement('button');
    btn.className = 'qp-tile';
    const art = tr.artworkUrl
      ? `<img src="${escapeHtml(tr.artworkUrl)}" class="track-art" style="width:38px;height:38px;border-radius:8px;" alt="" />`
      : `<div class="track-art" style="width:38px;height:38px;border-radius:8px;display:grid;place-items:center;color:#5B2ACB;font-weight:700;">♪</div>`;
    btn.innerHTML = `
      ${art}
      <div class="track-meta">
        <strong>${escapeHtml(tr.title)}</strong>
        <span>${escapeHtml(tr.author)} · ${formatDuration(tr.duration)}</span>
      </div>
    `;
    btn.addEventListener('click', () => playSongInVoice(tr.uri || `${tr.title} ${tr.author}`, `${tr.title} ${tr.author}`));
    box.appendChild(btn);
  }
}

function buildAlbumCard(tr) {
  const card = document.createElement('div');
  card.className = 'album-card';
  const art = tr.artworkUrl
    ? `<img src="${escapeHtml(tr.artworkUrl)}" alt="" />`
    : `<span style="font-size:26px;color:#5B2ACB;">♪</span>`;
  const liked = isLiked(tr);
  card.innerHTML = `
    <div class="album-cover">${art}</div>
    <strong title="${escapeHtml(tr.title)}">${escapeHtml(tr.title)}</strong>
    <span>${escapeHtml(tr.author)} · ${formatDuration(tr.duration)}</span>
    <div class="album-card-actions">
      <button class="btn btn-primary btn-sm" style="min-height:28px;padding:4px 10px;font-size:11.5px;">Play</button>
      <button class="bp-icon-btn" title="Like song">${liked ? '♥' : '♡'}</button>
    </div>
  `;
  card.querySelector('.btn-primary').addEventListener('click', (e) => {
    e.stopPropagation();
    playSongInVoice(tr.uri || `${tr.title} ${tr.author}`, `${tr.title} ${tr.author}`);
  });
  card.querySelector('.bp-icon-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleLike(tr);
    e.currentTarget.textContent = isLiked(tr) ? '♥' : '♡';
  });
  card.addEventListener('click', () => playSongInVoice(tr.uri || `${tr.title} ${tr.author}`, `${tr.title} ${tr.author}`));
  return card;
}

async function loadDiscoverShelves() {
  if (!state.connected) return;
  try {
    const data = await api('/api/music/discover');
    state.discoverShelves = data.shelves || [];
    renderQuickPicks();
    const container = $('musicShelvesContainer');
    if (!state.discoverShelves.length) {
      container.innerHTML = '<div class="card"><p class="muted-label">No Lavalink shelves available yet — use Search above to play any song!</p></div>';
      return;
    }
    container.innerHTML = '';
    for (const shelf of state.discoverShelves) {
      if (!shelf.tracks?.length) continue;
      const sec = document.createElement('div');
      sec.className = 'stack-10';
      const head = document.createElement('div');
      head.className = 'card-head';
      head.style.marginBottom = '0';
      head.innerHTML = `
        <h2>${escapeHtml(shelf.title)}</h2>
        <div class="row-actions">
          <button class="circle-arrow shelf-prev" aria-label="Scroll left">‹</button>
          <button class="circle-arrow shelf-next" aria-label="Scroll right">›</button>
        </div>
      `;
      const row = document.createElement('div');
      row.className = 'album-shelf';
      for (const tr of shelf.tracks) row.appendChild(buildAlbumCard(tr));
      head.querySelector('.shelf-prev').addEventListener('click', () => { row.scrollLeft -= 360; });
      head.querySelector('.shelf-next').addEventListener('click', () => { row.scrollLeft += 360; });
      sec.appendChild(head);
      sec.appendChild(row);
      container.appendChild(sec);
    }
  } catch {}
}

function renderQueueList() {
  const box = $('musicQueueList');
  if (!box) return;
  const p = getActivePlayer();
  if (!p || !p.queue?.length) {
    box.innerHTML = '<p class="muted-label">Queue is empty.</p>';
    return;
  }
  box.innerHTML = '';
  for (const q of p.queue) {
    const row = document.createElement('div');
    row.className = 'track-row';
    row.innerHTML = `
      <div class="track-meta">
        <strong>${escapeHtml(q.title)}</strong>
        <span>${escapeHtml(q.author)} · ${formatDuration(q.duration)}</span>
      </div>
      <button class="btn btn-secondary btn-sm">Remove</button>
    `;
    row.querySelector('button').addEventListener('click', async () => {
      const res = await api('/api/music/control', {
        method: 'POST',
        body: JSON.stringify({ guildId: p.guildId, action: 'remove', index: q.index }),
      });
      state.players = res.players || [];
      syncPlayerWidgets();
      renderQueueList();
    });
    box.appendChild(row);
  }
}

function renderLikedSongs() {
  const box = $('likedSongsContainer');
  if (!box) return;
  if (!state.likedSongs.length) {
    box.innerHTML = '<p class="muted-label">No liked songs yet. Click ★ or ♥ on any track to save it here.</p>';
    return;
  }
  box.innerHTML = '';
  for (const tr of state.likedSongs) {
    const row = document.createElement('div');
    row.className = 'track-row';
    const art = tr.artworkUrl
      ? `<img src="${escapeHtml(tr.artworkUrl)}" class="track-art" alt="" />`
      : `<div class="track-art" style="display:grid;place-items:center;color:#5B2ACB;font-weight:700;">♪</div>`;
    row.innerHTML = `
      <div class="track-left">
        ${art}
        <div class="track-meta">
          <strong>${escapeHtml(tr.title)}</strong>
          <span>${escapeHtml(tr.author)} · ${formatDuration(tr.duration)}</span>
        </div>
      </div>
      <div class="row-actions">
        <button class="btn btn-primary btn-sm">Play in Voice</button>
        <button class="btn btn-secondary btn-sm">Remove</button>
      </div>
    `;
    row.querySelector('.btn-primary').addEventListener('click', () => playSongInVoice(tr.uri || `${tr.title} ${tr.author}`));
    row.querySelector('.btn-secondary').addEventListener('click', () => toggleLike(tr));
    box.appendChild(row);
  }
}

async function loadMusic() {
  try {
    const data = await api('/api/music');
    state.players = data.players || [];
    syncPlayerWidgets();
    renderQueueList();
  } catch {}
}

async function searchMusic() {
  const query = $('musicQueryInput').value.trim();
  if (!query) return;
  if (!state.connected) return setFeedback('musicFeedback', 'Connect to the bot first.', true);
  setFeedback('musicFeedback', 'Searching...');
  try {
    const data = await api('/api/music/search', {
      method: 'POST',
      body: JSON.stringify({ guildId: state.activeGuildId, query }),
    });
    const shelf = $('searchResultsShelf');
    const box = $('musicSearchResults');
    shelf.style.display = 'flex';
    box.innerHTML = '';
    if (!data.tracks?.length) {
      box.innerHTML = '<p class="muted-label">No matching tracks found.</p>';
      setFeedback('musicFeedback', '');
      return;
    }
    setFeedback('musicFeedback', `Found ${data.tracks.length} track(s).`);
    for (const tr of data.tracks) box.appendChild(buildAlbumCard(tr));
  } catch (err) {
    setFeedback('musicFeedback', err.message, true);
  }
}

async function playSongInVoice(queryOverride, fallbackQuery = '') {
  const query = (queryOverride || $('musicQueryInput').value).trim();
  if (!query) return;
  if (!state.connected) return setFeedback('musicFeedback', 'Connect to the bot first.', true);
  const voiceChannelId = $('musicVoiceSelect').value;
  const textChannelId = $('musicTextSelect').value;
  setFeedback('musicFeedback', 'Starting playback...');
  try {
    const res = await api('/api/music/play', {
      method: 'POST',
      body: JSON.stringify({
        guildId: state.activeGuildId,
        voiceChannelId,
        textChannelId,
        query,
        fallbackQuery,
      }),
    });
    state.players = res.players || [];
    syncPlayerWidgets();
    renderQueueList();
    setFeedback('musicFeedback', `Queued: ${res.track?.title || query}`);
  } catch (err) {
    setFeedback('musicFeedback', err.message, true);
  }
}

async function controlPlayer(action, extra = {}) {
  const p = getActivePlayer();
  if (!p) return;
  try {
    const res = await api('/api/music/control', {
      method: 'POST',
      body: JSON.stringify({ guildId: p.guildId, action, ...extra }),
    });
    state.players = res.players || [];
    syncPlayerWidgets();
    renderQueueList();
  } catch (err) {
    setFeedback('musicFeedback', err.message, true);
  }
}

// ── Servers, Leaderboard, Members, Commands ─────────────────────────────────
async function loadServers() {
  const box = $('serversContainer');
  try {
    const data = await api('/api/servers');
    if (!data.configured) {
      box.innerHTML = '<p class="muted-label">Pterodactyl is not configured. Set <code>PTERODACTYL_URL</code> and <code>PTERODACTYL_CLIENT_API_KEY</code> in your bot env file.</p>';
      return;
    }
    if (!data.servers.length) {
      box.innerHTML = '<p class="muted-label">No Pterodactyl servers returned for the configured API key.</p>';
      return;
    }
    box.innerHTML = '';
    for (const srv of data.servers) {
      const card = document.createElement('div');
      card.className = 'server-row stack-10';
      card.style.flexDirection = 'column';
      card.style.alignItems = 'stretch';
      card.innerHTML = `
        <div class="card-head" style="margin-bottom:0">
          <div>
            <strong>${escapeHtml(srv.name || srv.identifier)}</strong>
            <div class="muted-label">ID: <code>${escapeHtml(srv.identifier || srv.uuid)}</code> · Status: ${escapeHtml(srv.status)}</div>
          </div>
          <div class="row-actions">
            <button class="btn btn-secondary btn-sm" data-stats="1">Live Stats</button>
            <button class="btn btn-primary btn-sm" data-power="start">Start</button>
            <button class="btn btn-secondary btn-sm" data-power="restart">Restart</button>
            <button class="btn btn-danger btn-sm" data-power="stop">Stop</button>
          </div>
        </div>
        <div class="muted-label srv-stats-line"></div>
        <div class="search-play-row">
          <input type="text" class="input mono srv-cmd-input" placeholder="Send console command (e.g. say Hello)" />
          <button class="btn btn-secondary btn-sm srv-cmd-btn">Run Command</button>
        </div>
      `;
      const statsEl = card.querySelector('.srv-stats-line');
      card.querySelector('[data-stats]').addEventListener('click', async () => {
        try {
          const r = await api(`/api/servers/${encodeURIComponent(srv.identifier)}/resources`);
          const mb = Math.round((r.resources?.memory_bytes || 0) / 1048576);
          const cpu = (r.resources?.cpu_absolute || 0).toFixed(1);
          statsEl.textContent = `State: ${r.current_state} · CPU: ${cpu}% · RAM: ${mb} MB`;
        } catch (e) {
          statsEl.textContent = `Stats unavailable: ${e.message}`;
        }
      });
      card.querySelectorAll('[data-power]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await api(`/api/servers/${encodeURIComponent(srv.identifier)}/power`, {
              method: 'POST',
              body: JSON.stringify({ signal: btn.dataset.power }),
            });
            statsEl.textContent = `Sent "${btn.dataset.power}" signal.`;
          } catch (e) {
            statsEl.textContent = `Power error: ${e.message}`;
          }
        });
      });
      card.querySelector('.srv-cmd-btn').addEventListener('click', async () => {
        const cmd = card.querySelector('.srv-cmd-input').value.trim();
        if (!cmd) return;
        try {
          await api(`/api/servers/${encodeURIComponent(srv.identifier)}/command`, {
            method: 'POST',
            body: JSON.stringify({ command: cmd }),
          });
          card.querySelector('.srv-cmd-input').value = '';
          statsEl.textContent = `Executed: ${cmd}`;
        } catch (e) {
          statsEl.textContent = `Error: ${e.message}`;
        }
      });
      box.appendChild(card);
    }
  } catch (err) {
    box.innerHTML = `<p class="feedback-text error">${escapeHtml(err.message)}</p>`;
  }
}

const LB_META = {
  overview: { title: 'Community Leaderboards Overview' },
  coins: { title: 'Top Coins Leaderboard' },
  xp: { title: 'Top XP & Tiers Leaderboard' },
  messages: { title: 'Top Messages Leaderboard' },
  voice: { title: 'Top Voice Minutes Leaderboard' },
  gtn: { title: 'Top GTN Champions' },
  invites: { title: 'Top Invites Leaderboard' },
};

function renderLeaderboardTab(tab = state.activeLbTab || 'overview') {
  state.activeLbTab = tab;
  document.querySelectorAll('#lbCategoryTabs .subtab-btn').forEach((b) => b.classList.toggle('active', b.dataset.lbtab === tab));
  if ($('lbSectionTitle')) $('lbSectionTitle').textContent = LB_META[tab]?.title || 'Leaderboard';

  const list = $('leaderboardList');
  const data = state.leaderboardData;
  if (!list || !data) return;

  if (tab === 'overview') {
    const sections = [
      { key: 'coins', label: 'Coins' },
      { key: 'xp', label: 'XP & Tiers' },
      { key: 'messages', label: 'Messages' },
      { key: 'voice', label: 'Voice' },
      { key: 'gtn', label: 'GTN Wins' },
      { key: 'invites', label: 'Invites' },
    ];
    list.innerHTML = `<div class="lb-overview-grid">${sections
      .map((sec) => {
        const rows = (data[sec.key] || []).slice(0, 5);
        const body = rows.length
          ? rows
              .map((r) => `<div class="lb-mini-row"><span><strong>#${r.rank}</strong> ${escapeHtml(r.username)}</span><span class="mono-xs">${escapeHtml(r.value)}</span></div>`)
              .join('')
          : '<span class="muted-label">No entries yet</span>';
        return `<div class="lb-mini-card"><h3>${sec.label}</h3>${body}</div>`;
      })
      .join('')}</div>`;
    return;
  }

  const rows = data[tab] || [];
  if (!rows.length) {
    list.innerHTML = `<p class="muted-label">No entries in ${escapeHtml(LB_META[tab]?.title || tab)} yet.</p>`;
    return;
  }
  list.innerHTML = rows
    .map(
      (r) => `
      <div class="track-row">
        <div class="track-meta"><strong>#${r.rank} · ${escapeHtml(r.username)}</strong><span>${escapeHtml(r.value)}</span></div>
      </div>
    `
    )
    .join('');
}

async function loadLeaderboard() {
  try {
    const q = state.activeGuildId ? `?guildId=${encodeURIComponent(state.activeGuildId)}` : '';
    const data = await api(`/api/leaderboard${q}`);
    state.leaderboardData = data;
    renderLeaderboardTab(state.activeLbTab || 'overview');

    const bossBox = $('worldBossDetails');
    if (data.boss) {
      bossBox.innerHTML = `
        <div class="stat-card">
          <span class="stat-label">${escapeHtml(data.boss.type.replace('_', ' ').toUpperCase())} (${escapeHtml(data.boss.status)})</span>
          <strong class="stat-value">${data.boss.hp.toLocaleString()} / ${data.boss.maxHp.toLocaleString()} HP</strong>
          <span class="stat-note">Reward Pool: ${data.boss.poolCoins} COINS · ${data.boss.participants} participant(s)</span>
        </div>
      `;
    } else {
      bossBox.innerHTML = '<p class="muted-label">World Boss is resting between raids.</p>';
    }
  } catch (err) {
    $('leaderboardList').innerHTML = `<p class="feedback-text error">${escapeHtml(err.message)}</p>`;
  }
}

async function loadMembers() {
  if (!state.activeGuildId || !state.connected) return;
  try {
    const q = $('memberSearchInput')?.value?.trim() || '';
    const data = await api(`/api/guilds/${state.activeGuildId}/members?q=${encodeURIComponent(q)}`);
    state.members = data.members || [];

    for (const sel of [$('dmMemberSelect'), $('funTargetSelect')]) {
      if (!sel) continue;
      sel.innerHTML = '<option value="">Select member...</option>';
      for (const m of state.members.filter((x) => !x.bot)) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = `${m.displayName} (@${m.username})`;
        sel.appendChild(opt);
      }
    }

    const box = $('membersListContainer');
    if (!box) return;
    if (!state.members.length) {
      box.innerHTML = '<p class="muted-label">No matching members found.</p>';
      return;
    }
    box.innerHTML = '';
    for (const m of state.members) {
      const row = document.createElement('div');
      row.className = 'member-row';
      row.innerHTML = `
        <div class="track-left">
          <img src="${escapeHtml(m.avatarUrl)}" class="track-art" style="width:34px;height:34px;border-radius:999px;" alt="" />
          <div class="track-meta"><strong>${escapeHtml(m.displayName)} ${m.bot ? '(Bot)' : ''}</strong><span>@${escapeHtml(m.username)}</span></div>
        </div>
        <div class="row-actions">
          <button class="btn btn-secondary btn-sm" data-mod="timeout">Timeout 10m</button>
          <button class="btn btn-secondary btn-sm" data-mod="kick">Kick</button>
          <button class="btn btn-danger btn-sm" data-mod="ban">Ban</button>
        </div>
      `;
      row.querySelectorAll('[data-mod]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await api('/api/moderation/action', {
              method: 'POST',
              body: JSON.stringify({ guildId: state.activeGuildId, userId: m.id, action: btn.dataset.mod, minutes: 10 }),
            });
            setFeedback('modFeedback', `Applied ${btn.dataset.mod} to ${m.displayName}`);
          } catch (e) {
            setFeedback('modFeedback', e.message, true);
          }
        });
      });
      box.appendChild(row);
    }
  } catch (err) {
    setFeedback('modFeedback', err.message, true);
  }
}

async function loadGuildSettings() {
  if (!state.activeGuildId) return;
  try {
    const s = await api(`/api/guilds/${state.activeGuildId}/settings`);
    $('settingPrefixInput').value = s.prefix || '!';
    $('settingAiChannelSelect').value = s.aiChannelId || '';
    $('settingSuggestionChannelSelect').value = s.suggestionChannelId || '';
  } catch (err) {
    setFeedback('settingsFeedback', err.message, true);
  }
}

async function loadCommands() {
  try {
    const data = await api('/api/commands');
    state.commands = data.commands || [];
    renderCommandChips();
  } catch {}
}

function renderCommandChips(filterText = '') {
  const q = filterText.trim().toLowerCase();
  const chips = $('commandChips');
  const filtered = state.commands.filter((c) => !q || c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q));
  chips.innerHTML = filtered.length
    ? filtered.map((c) => `<span class="cmd-chip" title="${escapeHtml(c.description)}">/${escapeHtml(c.name)}</span>`).join('')
    : '<span class="muted-label">No matching commands.</span>';
}

async function initDashboardApp() {
  try {
    const isNativeDesktop = Boolean(window.pywebview?.api);
    if (!isNativeDesktop) {
      document.body.classList.add('is-web');
    }

  $('winMinBtn').addEventListener('click', () => window.victusDesktop.minimize());
  $('winMaxBtn').addEventListener('click', () => window.victusDesktop.maximize());
  $('winCloseBtn').addEventListener('click', () => window.victusDesktop.close());

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.querySelectorAll('[data-jump]').forEach((el) => {
    el.addEventListener('click', () => switchView(el.dataset.jump));
  });

  // Dynamic Island Toggle with smooth spring state
  $('islandToggleBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = $('islandDropdown').classList.toggle('open');
    $('islandToggleBtn').classList.toggle('is-expanded', isOpen);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.island-anchor')) {
      $('islandDropdown').classList.remove('open');
      $('islandToggleBtn').classList.remove('is-expanded');
    }
    if (!e.target.closest('.fs-vol-wrap')) {
      $('fsVolumePopover')?.classList.remove('open');
    }
  });

  // Wire Dynamic Island, Hero Island, and Bottom Player controls uniformly
  const playToggle = () => {
    const p = getActivePlayer();
    if (!p) return switchView('music');
    controlPlayer(p.paused ? 'resume' : 'pause');
  };
  const likeCurrent = () => {
    const p = getActivePlayer();
    if (p?.track) toggleLike(p.track);
  };
  $('islandPlayBtn').addEventListener('click', playToggle);
  $('heroPlayBtn').addEventListener('click', playToggle);
  $('bpPlayBtn').addEventListener('click', playToggle);
  $('islandPrevBtn').addEventListener('click', () => controlPlayer('previous'));
  $('heroPrevBtn').addEventListener('click', () => controlPlayer('previous'));
  $('bpPrevBtn').addEventListener('click', () => controlPlayer('previous'));
  $('islandNextBtn').addEventListener('click', () => controlPlayer('skip'));
  $('heroNextBtn').addEventListener('click', () => controlPlayer('skip'));
  $('bpNextBtn').addEventListener('click', () => controlPlayer('skip'));
  $('heroStopBtn').addEventListener('click', () => controlPlayer('stop'));
  $('islandStarBtn').addEventListener('click', likeCurrent);
  $('heroStarBtn').addEventListener('click', likeCurrent);
  $('bpLikeBtn').addEventListener('click', likeCurrent);
  $('islandOpenStudioBtn').addEventListener('click', () => {
    $('islandDropdown').classList.remove('open');
    $('islandToggleBtn').classList.remove('is-expanded');
    switchView('music');
  });
  $('bpShuffleBtn').addEventListener('click', () => controlPlayer('shuffle'));
  $('bpLoopBtn').addEventListener('click', () => {
    const p = getActivePlayer();
    if (!p) return;
    const next = p.repeatMode === 'off' ? 'track' : p.repeatMode === 'track' ? 'queue' : 'off';
    controlPlayer('loop', { repeatMode: next });
  });

  // Live volume sliders (immediate wave reactivity + bot control on release)
  const handleVolInput = (val) => {
    state.volumeDragging = true;
    state.liveVolume = Math.max(0, Math.min(100, Number(val)));
    if ($('bpVolumeSlider')) $('bpVolumeSlider').value = String(state.liveVolume);
    if ($('fsVolumeSlider')) $('fsVolumeSlider').value = String(state.liveVolume);
    if ($('fsVolumePct')) $('fsVolumePct').textContent = `${Math.round(state.liveVolume)}%`;
  };
  const handleVolCommit = async (val) => {
    state.volumeDragging = false;
    state.liveVolume = Math.max(0, Math.min(100, Number(val)));
    await controlPlayer('volume', { volume: state.liveVolume });
  };
  $('bpVolumeSlider').addEventListener('input', (e) => handleVolInput(e.target.value));
  $('bpVolumeSlider').addEventListener('change', (e) => handleVolCommit(e.target.value));
  $('fsVolumeSlider').addEventListener('input', (e) => handleVolInput(e.target.value));
  $('fsVolumeSlider').addEventListener('change', (e) => handleVolCommit(e.target.value));
  $('fsVolumeBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    $('fsVolumePopover').classList.toggle('open');
  });

  // Click-to-seek on all progress tracks
  for (const trackEl of [$('islandProgTrack'), $('heroProgTrack'), $('bpProgTrack'), $('fsProgTrack')]) {
    if (!trackEl) continue;
    trackEl.addEventListener('click', (e) => {
      const p = getActivePlayer();
      const dur = p?.track?.duration || 0;
      if (!dur) return;
      const rect = trackEl.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const targetMs = Math.round(dur * ratio);
      state.localPositionMs = targetMs;
      syncPlayerWidgets();
      controlPlayer('seek', { positionMs: targetMs });
    });
  }

  // Fullscreen Music Mode wiring
  const updateOffsetLabel = () => {
    const sec = (state.lyricsOffsetMs || 0) / 1000;
    const label = `${sec > 0 ? '+' : ''}${sec.toFixed(1)}s`;
    if ($('lyricsOffsetVal')) $('lyricsOffsetVal').textContent = label;
    localStorage.setItem('victus_lyrics_offset_ms', String(state.lyricsOffsetMs || 0));
    state.lastActiveLyricIdx = -1;
    renderFsLyrics(state.localPositionMs);
  };
  $('lyricsOffsetMinusBtn').addEventListener('click', () => {
    state.lyricsOffsetMs = (state.lyricsOffsetMs || 0) - 500;
    updateOffsetLabel();
  });
  $('lyricsOffsetPlusBtn').addEventListener('click', () => {
    state.lyricsOffsetMs = (state.lyricsOffsetMs || 0) + 500;
    updateOffsetLabel();
  });
  $('lyricsOffsetResetBtn').addEventListener('click', () => {
    state.lyricsOffsetMs = 0;
    updateOffsetLabel();
  });
  updateOffsetLabel();

  const setFsMode = (mode) => {
    state.fsMode = mode;
    $('fsBody').className = `fs-body mode-${mode}`;
    document.querySelectorAll('.fs-mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.fsmode === mode));
    $('fsLyricsToolbar').style.display = mode === 'lyrics' ? 'flex' : 'none';
    $('fsLyricsBox').style.display = mode === 'lyrics' ? 'flex' : 'none';
    $('fsQueueBox').style.display = mode === 'queue' ? 'flex' : 'none';
    if (mode === 'lyrics') {
      state.lastActiveLyricIdx = -1;
      renderFsLyrics(state.localPositionMs);
    }
  };
  const openFs = () => {
    $('fsMusicOverlay').classList.add('open');
    setFsMode(state.fsMode || 'album');
    syncPlayerWidgets();
    startWaveVisualizer();
  };
  $('openFullscreenMusicBtn').addEventListener('click', openFs);
  $('bpFullscreenBtn').addEventListener('click', openFs);
  $('fsCloseBtn').addEventListener('click', () => $('fsMusicOverlay').classList.remove('open'));
  document.querySelectorAll('.fs-mode-btn').forEach((b) => {
    b.addEventListener('click', () => setFsMode(b.dataset.fsmode));
  });
  $('fsPlayBtn').addEventListener('click', playToggle);
  $('fsPrevBtn').addEventListener('click', () => controlPlayer('previous'));
  $('fsNextBtn').addEventListener('click', () => controlPlayer('skip'));
  $('fsLikeBtn').addEventListener('click', likeCurrent);
  $('fsShuffleBtn').addEventListener('click', () => controlPlayer('shuffle'));
  $('fsLoopBtn').addEventListener('click', () => {
    const p = getActivePlayer();
    if (!p) return;
    const next = p.repeatMode === 'off' ? 'track' : p.repeatMode === 'track' ? 'queue' : 'off';
    controlPlayer('loop', { repeatMode: next });
  });

  // Smooth 80ms progress & word-by-word synced lyrics ticker
  setInterval(() => {
    const p = getActivePlayer();
    if (p && p.playing && !p.paused && p.track) {
      const now = Date.now();
      state.localPositionMs = Math.min(p.track.duration || 0, (state.localPositionMs || 0) + (now - state.lastTickAt));
      state.lastTickAt = now;
      syncPlayerWidgets();
    } else {
      state.lastTickAt = Date.now();
    }
  }, 80);

  // Music Studio Search & Play
  $('musicSearchBtn').addEventListener('click', searchMusic);
  $('musicPlayDirectBtn').addEventListener('click', () => playSongInVoice());
  $('musicQueryInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') searchMusic(); });
  $('clearSearchBtn').addEventListener('click', () => { $('searchResultsShelf').style.display = 'none'; });
  $('refreshMusicBtn').addEventListener('click', loadMusic);
  $('qpLeftBtn').addEventListener('click', () => { $('quickPicksContainer').scrollLeft -= 250; });
  $('qpRightBtn').addEventListener('click', () => { $('quickPicksContainer').scrollLeft += 250; });
  $('playAllLikedBtn').addEventListener('click', async () => {
    if (!state.likedSongs.length) return;
    switchView('music');
    for (const tr of state.likedSongs.slice(0, 10)) {
      await playSongInVoice(tr.uri || `${tr.title} ${tr.author}`);
    }
  });

  // Ctrl+K Quick Command Search
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      $('quickJumpInput').focus();
    }
  });
  $('quickJumpInput').addEventListener('input', (e) => {
    const val = e.target.value.trim();
    if (val && state.connected) {
      if (!state.commands.length) loadCommands();
      switchView('economy');
      $('cmdFilterInput').value = val;
      renderCommandChips(val);
    }
  });
  $('cmdFilterInput').addEventListener('input', (e) => renderCommandChips(e.target.value));

  $('guildSwitcher').addEventListener('change', (e) => {
    state.activeGuildId = e.target.value;
    populateChannelSelects();
    loadMembers().catch(() => {});
  });

  async function scanAndShowBots(autoSingleConnect = false) {
    const detected = await window.victusDesktop.autoDetectBot();
    const listEl = $('autoDetectList');
    const bots = Array.isArray(detected?.bots) && detected.bots.length
      ? detected.bots
      : (detected?.found ? [detected] : []);

    if (!bots.length) {
      if (listEl) listEl.style.display = 'none';
      setFeedback('connFeedback', 'No local bot token found. Start the bot first or paste your token.', true);
      return;
    }

    // Probe live /api/health on each detected bot so user sees which ones are online
    const enriched = await Promise.all(bots.map(async (b) => {
      try {
        const res = await fetch(`${b.url}/api/health`, { signal: AbortSignal.timeout(1600) });
        const h = await res.json().catch(() => ({}));
        return { ...b, online: res.ok && h.ok, botTag: h.botTag || b.name, pingMs: h.pingMs ?? 0 };
      } catch {
        return { ...b, online: false, botTag: b.name, pingMs: 0 };
      }
    }));

    if (listEl) {
      listEl.innerHTML = '';
      listEl.style.display = 'grid';
      for (const b of enriched) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'bot-pick-card';
        card.innerHTML = `
          <div class="bot-pick-meta">
            <strong>${escapeHtml(b.name || 'Discord Bot')}</strong>
            <span>${escapeHtml(b.botTag)} · ${escapeHtml(b.url.replace(/^https?:\/\//, ''))}</span>
          </div>
          <span class="bot-pick-pill ${b.online ? '' : 'offline'}">${b.online ? 'Online · Select' : 'Offline'}</span>
        `;
        card.addEventListener('click', async () => {
          $('connUrlInput').value = b.url;
          $('connTokenInput').value = b.token;
          setFeedback('connFeedback', `Connecting to ${b.name}...`);
          await connectToBot();
        });
        listEl.appendChild(card);
      }
    }

    if (autoSingleConnect && enriched.length === 1 && enriched[0].online) {
      $('connUrlInput').value = enriched[0].url;
      $('connTokenInput').value = enriched[0].token;
      await connectToBot();
    } else {
      setFeedback('connFeedback', `Detected ${enriched.length} bot(s). Select one above to connect.`);
    }
  }

  $('autoDetectBtn').addEventListener('click', () => scanAndShowBots(false));

  $('connectBtn').addEventListener('click', connectToBot);
  $('disconnectBtn').addEventListener('click', () => {
    if (state.ws) try { state.ws.onclose = null; state.ws.close(); } catch {}
    state.ws = null;
    applyBotTheme('', '', '');
    document.body.classList.add('not-connected');
    setConnectionStatus(false);
    switchView('connection');
    setFeedback('connFeedback', 'Disconnected.');
  });
  $('toggleTokenVisBtn').addEventListener('click', () => {
    const inp = $('connTokenInput');
    const hidden = inp.type === 'password';
    inp.type = hidden ? 'text' : 'password';
    $('toggleTokenVisBtn').textContent = hidden ? 'Hide Token' : 'Show Token';
  });

  const syncHandler = async () => {
    if (!state.connected) return alert('Connect to the bot first.');
    try {
      const res = await api('/api/commands/sync', { method: 'POST' });
      alert(`Synced ${res.count} slash commands with Discord!`);
    } catch (e) {
      alert(`Sync failed: ${e.message}`);
    }
  };
  $('syncCommandsBtn').addEventListener('click', syncHandler);
  $('consoleSyncBtn').addEventListener('click', syncHandler);
  $('econSyncBtn').addEventListener('click', syncHandler);

  // Messages, DMs, Fun, Polls & Giveaways
  $('sendAnnounceBtn').addEventListener('click', async () => {
    if (!state.connected) return setFeedback('announceFeedback', 'Connect to the bot first.', true);
    const fmt = $('announceTypeSelect').value;
    try {
      await api('/api/announce', {
        method: 'POST',
        body: JSON.stringify({
          channelId: $('announceChannelSelect').value,
          type: fmt === 'plain' ? 'info' : fmt,
          plainText: fmt === 'plain',
          title: $('announceTitleInput').value.trim(),
          message: $('announceMessageInput').value.trim(),
        }),
      });
      setFeedback('announceFeedback', 'Sent to Discord!');
    } catch (e) {
      setFeedback('announceFeedback', e.message, true);
    }
  });

  $('dmMemberSelect').addEventListener('change', (e) => {
    if (e.target.value) $('dmUserIdInput').value = e.target.value;
  });
  $('sendDmBtn').addEventListener('click', async () => {
    if (!state.connected) return setFeedback('dmFeedback', 'Connect to the bot first.', true);
    try {
      const res = await api('/api/dm', {
        method: 'POST',
        body: JSON.stringify({
          guildId: state.activeGuildId,
          userId: $('dmUserIdInput').value.trim(),
          message: $('dmMessageInput').value.trim(),
        }),
      });
      setFeedback('dmFeedback', `DM delivered to ${res.recipient}!`);
    } catch (e) {
      setFeedback('dmFeedback', e.message, true);
    }
  });

  $('sendFunBtn').addEventListener('click', async () => {
    if (!state.connected) return setFeedback('funFeedback', 'Connect to the bot first.', true);
    const targetId = $('funTargetSelect').value;
    const channelId = $('announceChannelSelect').value;
    if (!targetId || !channelId) return setFeedback('funFeedback', 'Select a channel and target member.', true);
    try {
      await api('/api/fun/action', {
        method: 'POST',
        body: JSON.stringify({ channelId, action: $('funActionSelect').value, targetId }),
      });
      setFeedback('funFeedback', 'Fun GIF sent!');
    } catch (e) {
      setFeedback('funFeedback', e.message, true);
    }
  });

  $('createPollBtn').addEventListener('click', async () => {
    if (!state.connected) return setFeedback('pollFeedback', 'Connect to the bot first.', true);
    try {
      await api('/api/poll/create', {
        method: 'POST',
        body: JSON.stringify({
          channelId: $('pollChannelSelect').value,
          question: $('pollQuestionInput').value.trim(),
          options: $('pollOptionsInput').value.split('\n'),
          hours: Number($('pollHoursInput').value || 24),
        }),
      });
      setFeedback('pollFeedback', 'Poll posted in Discord!');
    } catch (e) {
      setFeedback('pollFeedback', e.message, true);
    }
  });

  $('createGiveawayBtn').addEventListener('click', async () => {
    if (!state.connected) return setFeedback('giveawayFeedback', 'Connect to the bot first.', true);
    try {
      await api('/api/giveaway/create', {
        method: 'POST',
        body: JSON.stringify({
          channelId: $('giveawayChannelSelect').value,
          prize: $('giveawayPrizeInput').value.trim(),
          winners: Number($('giveawayWinnersInput').value || 1),
          durationMinutes: Number($('giveawayMinutesInput').value || 60),
          note: $('giveawayNoteInput').value.trim(),
        }),
      });
      setFeedback('giveawayFeedback', 'Giveaway launched!');
    } catch (e) {
      setFeedback('giveawayFeedback', e.message, true);
    }
  });

  // Guild Settings & Presence
  $('saveGuildSettingsBtn').addEventListener('click', async () => {
    if (!state.connected || !state.activeGuildId) return setFeedback('settingsFeedback', 'Connect and select a guild first.', true);
    try {
      await api(`/api/guilds/${state.activeGuildId}/settings`, {
        method: 'POST',
        body: JSON.stringify({
          prefix: $('settingPrefixInput').value.trim(),
          aiChannelId: $('settingAiChannelSelect').value || null,
          suggestionChannelId: $('settingSuggestionChannelSelect').value || null,
        }),
      });
      setFeedback('settingsFeedback', 'Settings saved!');
    } catch (e) {
      setFeedback('settingsFeedback', e.message, true);
    }
  });

  $('updatePresenceBtn').addEventListener('click', async () => {
    if (!state.connected) return setFeedback('presenceFeedback', 'Connect to the bot first.', true);
    try {
      await api('/api/bot/presence', {
        method: 'POST',
        body: JSON.stringify({
          status: $('presenceStatusSelect').value,
          activityType: $('presenceTypeSelect').value,
          activityText: $('presenceTextInput').value.trim(),
        }),
      });
      setFeedback('presenceFeedback', 'Bot status updated!');
    } catch (e) {
      setFeedback('presenceFeedback', e.message, true);
    }
  });

  $('loadMembersBtn').addEventListener('click', loadMembers);
  $('memberSearchInput').addEventListener('input', () => loadMembers());
  $('reloadGuildSettingsBtn').addEventListener('click', () => {
    loadGuildSettings();
    loadMembers();
    loadAllSecurityConfigs();
  });
  $('refreshLeaderboardBtn').addEventListener('click', loadLeaderboard);

  document.querySelectorAll('#lbCategoryTabs .subtab-btn').forEach((btn) => {
    btn.addEventListener('click', () => renderLeaderboardTab(btn.dataset.lbtab));
  });

  document.querySelectorAll('#modSubtabs .subtab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.modtab;
      document.querySelectorAll('#modSubtabs .subtab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.mod-tab-pane').forEach((p) => p.classList.toggle('active', p.id === `modpane-${tab}`));
    });
  });

  $('saveAutomodBtn').addEventListener('click', saveAutomodConfig);
  $('resetAutomodBtn').addEventListener('click', async () => {
    if (!state.connected || !state.activeGuildId) return;
    try {
      const res = await api(`/api/guilds/${state.activeGuildId}/automod`, { method: 'POST', body: JSON.stringify({ reset: true }) });
      renderAutomodConfig(res.config);
      setFeedback('automodFeedback', 'AutoMod reset to defaults.');
    } catch (e) {
      setFeedback('automodFeedback', e.message, true);
    }
  });
  $('saveAntinukeBtn').addEventListener('click', saveAntinukeConfig);
  $('saveTicketsBtn').addEventListener('click', saveTicketConfig);
  $('addTicketCatBtn').addEventListener('click', addTicketCategory);
  $('postTicketPanelBtn').addEventListener('click', postTicketPanelToChannel);
  $('saveExtrasBtn').addEventListener('click', saveExtrasConfig);

  $('aiSendBtn').addEventListener('click', async () => {
    if (!state.connected) return setFeedback('aiFeedback', 'Connect to the bot first.', true);
    const q = $('aiPromptInput').value.trim();
    if (!q) return;
    $('aiOutputBox').textContent = 'Querying bot AI...';
    setFeedback('aiFeedback', '');
    try {
      const res = await api('/api/ai/ask', { method: 'POST', body: JSON.stringify({ question: q }) });
      $('aiOutputBox').textContent = res.answer || '(empty reply)';
    } catch (e) {
      $('aiOutputBox').textContent = `Error: ${e.message}`;
      setFeedback('aiFeedback', e.message, true);
    }
  });

  $('refreshServersBtn').addEventListener('click', loadServers);
  $('clearLogsBtn').addEventListener('click', () => { state.logs = []; renderLogs(); });

  const closeMobileSidebar = () => {
    $('appSidebar')?.classList.remove('open');
    $('sidebarBackdrop')?.classList.remove('open');
  };
  $('mobileMenuBtn')?.addEventListener('click', () => {
    const open = $('appSidebar')?.classList.toggle('open');
    $('sidebarBackdrop')?.classList.toggle('open', Boolean(open));
  });
  $('sidebarBackdrop')?.addEventListener('click', closeMobileSidebar);

  renderQuickPicks();
  renderLikedSongs();

  await waitForDesktopBridge();
  const isDesktopReady = Boolean(window.pywebview?.api);
  document.body.classList.toggle('is-web', !isDesktopReady);

  let saved = null;
  try {
    saved = await window.victusDesktop.getConfig();
  } catch {}
  const isHostedHttp =
    window.location.protocol.startsWith('http') &&
    window.location.hostname !== 'appassets.androidplatform.net';

  document.body.classList.add('not-connected');
  switchView('connection');

  if (saved?.url) {
    $('connUrlInput').value = saved.url;
  } else if (isHostedHttp) {
    $('connUrlInput').value = window.location.origin;
  }
  if (saved?.token) $('connTokenInput').value = saved.token;

  if (isDesktopReady) {
    await scanAndShowBots(false);
  }
  } catch (initErr) {
    setFeedback('connFeedback', `Init error: ${initErr?.message || initErr}`, true);
  }
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', initDashboardApp, { once: true });
} else {
  initDashboardApp();
}

async function waitForDesktopBridge() {
  if (window.victusDesktop) return window.victusDesktop;
  if (window.pywebview?.api) {
    window.victusDesktop = {
      minimize: () => window.pywebview.api.minimize(),
      maximize: () => window.pywebview.api.maximize(),
      close: () => window.pywebview.api.close(),
      getConfig: () => window.pywebview.api.get_config(),
      saveConfig: (cfg) => window.pywebview.api.save_config(cfg),
      autoDetectBot: () => window.pywebview.api.auto_detect_bot(),
      openExternal: (url) => window.pywebview.api.open_external(url),
    };
    return window.victusDesktop;
  }
  const maybeWebView = !window.location.protocol.startsWith('http');
  if (maybeWebView) {
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      window.addEventListener('pywebviewready', finish, { once: true });
      const check = setInterval(() => {
        if (window.victusDesktop || window.pywebview?.api) { clearInterval(check); finish(); }
      }, 30);
      setTimeout(() => { clearInterval(check); finish(); }, 800);
    });
  }
  if (!window.victusDesktop && window.pywebview?.api) {
    window.victusDesktop = {
      minimize: () => window.pywebview.api.minimize(),
      maximize: () => window.pywebview.api.maximize(),
      close: () => window.pywebview.api.close(),
      getConfig: () => window.pywebview.api.get_config(),
      saveConfig: (cfg) => window.pywebview.api.save_config(cfg),
      autoDetectBot: () => window.pywebview.api.auto_detect_bot(),
      openExternal: (url) => window.pywebview.api.open_external(url),
    };
  }
  return window.victusDesktop || {
    minimize: () => {},
    maximize: () => {},
    close: () => window.close(),
    getConfig: async () => JSON.parse(localStorage.getItem('victus_cfg') || '{"url":"http://127.0.0.1:3847","token":""}'),
    saveConfig: async (cfg) => localStorage.setItem('victus_cfg', JSON.stringify(cfg)),
    autoDetectBot: async () => ({ found: false }),
    openExternal: (u) => window.open(u, '_blank'),
  };
}

let waveRafId = 0;
let waveSmoothAmp = 0.12;
let waveSmoothSpeed = 0.015;
let wavePhase = 0;

function startWaveVisualizer() {
  const canvas = $('fsWaveCanvas');
  const overlay = $('fsMusicOverlay');
  if (!canvas || !overlay) return;
  if (waveRafId) cancelAnimationFrame(waveRafId);

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const draw = () => {
    if (!overlay.classList.contains('open')) {
      waveRafId = 0;
      return;
    }

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.floor(rect.width * dpr));
    const h = Math.max(100, Math.floor(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const p = getActivePlayer();
    const playing = Boolean(p && p.playing && !p.paused);
    const vol = Math.max(0, Math.min(100, Number(state.liveVolume ?? p?.volume ?? 80))) / 100;

    const targetAmp = playing ? (vol <= 0.01 ? 0.03 : 0.1 + Math.pow(vol, 1.1) * 0.9) : 0.05;
    const targetSpeed = playing ? (0.018 + vol * 0.036) : 0.006;

    waveSmoothAmp += (targetAmp - waveSmoothAmp) * 0.08;
    waveSmoothSpeed += (targetSpeed - waveSmoothSpeed) * 0.08;
    wavePhase += waveSmoothSpeed;

    ctx.clearRect(0, 0, w, h);

    const layers = [
      { freq: 0.0034, speedMul: 1.0, ampScale: 0.42, yBase: 0.62, fill: 'rgba(91, 42, 203, 0.34)', phaseOffset: 0 },
      { freq: 0.0046, speedMul: -0.78, ampScale: 0.30, yBase: 0.70, fill: 'rgba(138, 102, 226, 0.22)', phaseOffset: 1.8 },
      { freq: 0.0026, speedMul: 0.55, ampScale: 0.22, yBase: 0.78, fill: 'rgba(245, 241, 255, 0.11)', phaseOffset: 3.4 },
    ];

    const beatPulse = playing ? 1 + 0.14 * Math.sin(wavePhase * 2.3) * vol : 1;

    for (const layer of layers) {
      ctx.beginPath();
      const baseY = h * layer.yBase;
      const maxWaveH = h * layer.ampScale * waveSmoothAmp * beatPulse;
      ctx.moveTo(0, h);
      const step = Math.max(6, Math.floor(w / 120));
      for (let x = 0; x <= w + step; x += step) {
        const normX = x / dpr;
        const primary = Math.sin(normX * layer.freq + wavePhase * layer.speedMul + layer.phaseOffset);
        const harmonic = Math.sin(normX * (layer.freq * 1.9) - wavePhase * 1.4 + layer.phaseOffset) * 0.35;
        const y = baseY - (primary + harmonic) * maxWaveH * 0.72;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = layer.fill;
      ctx.fill();
    }

    waveRafId = requestAnimationFrame(draw);
  };

  waveRafId = requestAnimationFrame(draw);
}

// ── AutoMod, Anti-Nuke, Tickets, Welcome & Audit Configs ──────────────────────
const AUTOMOD_LABELS = {
  profanity: 'Profanity (multilingual)',
  words: 'Blocked words',
  regex: 'Regex patterns',
  links: 'Links & invites',
  mentions: 'Mass mentions',
  spam: 'Message spam',
  duplicates: 'Duplicate messages',
  caps: 'Excessive caps',
  emojis: 'Emoji spam',
  zalgo: 'Zalgo / glitch text',
  newlines: 'Newline spam',
  attachments: 'Attachment flood',
};

const ANTINUKE_KEYS = [
  ['anti_kick', 'Anti-Kick'],
  ['anti_ban', 'Anti-Ban'],
  ['anti_ban_remove', 'Anti-Unban'],
  ['anti_channel_create', 'Anti-Channel Create'],
  ['anti_channel_delete', 'Anti-Channel Delete'],
  ['anti_role_create', 'Anti-Role Create'],
  ['anti_role_delete', 'Anti-Role Delete'],
  ['anti_role_update', 'Anti-Role Update'],
  ['anti_emoji_delete', 'Anti-Emoji Delete'],
  ['anti_sticker_delete', 'Anti-Sticker Delete'],
  ['anti_guild_update', 'Anti-Guild Update'],
];

const AUDIT_EVENT_KEYS = [
  ['message_edit', 'Message Edits'],
  ['message_delete', 'Message Deletes'],
  ['member_join', 'Member Joins'],
  ['member_leave', 'Member Leaves'],
  ['ban', 'Bans'],
  ['unban', 'Unbans'],
];

async function loadAllSecurityConfigs() {
  if (!state.activeGuildId || !state.connected) return;
  const gid = state.activeGuildId;
  const [am, an, tk, ex] = await Promise.all([
    api(`/api/guilds/${gid}/automod`).catch(() => null),
    api(`/api/guilds/${gid}/antinuke`).catch(() => null),
    api(`/api/guilds/${gid}/tickets`).catch(() => null),
    api(`/api/guilds/${gid}/extras`).catch(() => null),
  ]);
  if (am?.config) renderAutomodConfig(am.config);
  if (an?.config) renderAntinukeConfig(an.config);
  if (tk) renderTicketsConfig(tk);
  if (ex) renderExtrasConfig(ex);
}

function renderAutomodConfig(cfg) {
  state.automodConfig = cfg;
  $('amEnabledChk').checked = Boolean(cfg.enabled);
  $('amLogChannelSelect').value = cfg.logChannelId || '';
  $('amDmSelect').value = cfg.dmOnAction === false ? 'false' : 'true';
  $('amWarnThreshold').value = String(cfg.escalation?.warnThreshold ?? 3);
  $('amSuspThreshold').value = String(cfg.escalation?.suspensionThreshold ?? 3);
  $('amRaidEnabledChk').checked = Boolean(cfg.raid?.enabled);
  $('amRaidJoinThreshold').value = String(cfg.raid?.joinThreshold ?? 10);
  $('amRaidWindowSec').value = String(cfg.raid?.joinWindowSeconds ?? 15);
  $('amRaidLockdownMin').value = String(cfg.raid?.lockdownMinutes ?? 10);
  $('amRaidAction').value = cfg.raid?.action || 'timeout';

  const box = $('automodFiltersList');
  if (!box) return;
  box.innerHTML = '';
  for (const [key, label] of Object.entries(AUTOMOD_LABELS)) {
    const f = cfg.filters?.[key] || { enabled: false, action: 'delete' };
    const row = document.createElement('div');
    row.className = 'filter-rule-row';
    row.innerHTML = `
      <label class="toggle-chip" style="background:transparent;border:none;padding:0">
        <input type="checkbox" data-am-enable="${key}" ${f.enabled ? 'checked' : ''} />
        <span>${label}</span>
      </label>
      <select class="input input-sm" style="width:130px;min-height:34px;padding:4px 8px" data-am-action="${key}">
        ${['delete', 'warn', 'timeout', 'kick', 'ban', 'log']
          .map((act) => `<option value="${act}" ${f.action === act ? 'selected' : ''}>${act}</option>`)
          .join('')}
      </select>
    `;
    box.appendChild(row);
  }
}

async function saveAutomodConfig() {
  if (!state.connected || !state.activeGuildId) return setFeedback('automodFeedback', 'Connect first.', true);
  const base = state.automodConfig || { filters: {}, escalation: {}, raid: {} };
  const filters = structuredClone(base.filters || {});
  document.querySelectorAll('[data-am-enable]').forEach((chk) => {
    const k = chk.dataset.amEnable;
    filters[k] = { ...(filters[k] || {}), enabled: chk.checked };
  });
  document.querySelectorAll('[data-am-action]').forEach((sel) => {
    const k = sel.dataset.amAction;
    filters[k] = { ...(filters[k] || {}), action: sel.value };
  });

  try {
    const res = await api(`/api/guilds/${state.activeGuildId}/automod`, {
      method: 'POST',
      body: JSON.stringify({
        updates: {
          enabled: $('amEnabledChk').checked,
          logChannelId: $('amLogChannelSelect').value || null,
          dmOnAction: $('amDmSelect').value === 'true',
          escalation: {
            ...(base.escalation || {}),
            warnThreshold: Number($('amWarnThreshold').value || 3),
            suspensionThreshold: Number($('amSuspThreshold').value || 3),
          },
          raid: {
            ...(base.raid || {}),
            enabled: $('amRaidEnabledChk').checked,
            joinThreshold: Number($('amRaidJoinThreshold').value || 10),
            joinWindowSeconds: Number($('amRaidWindowSec').value || 15),
            lockdownMinutes: Number($('amRaidLockdownMin').value || 10),
            action: $('amRaidAction').value,
          },
          filters,
        },
      }),
    });
    state.automodConfig = res.config;
    setFeedback('automodFeedback', 'AutoMod config saved!');
  } catch (e) {
    setFeedback('automodFeedback', e.message, true);
  }
}

function renderAntinukeConfig(cfg) {
  state.antinukeConfig = cfg;
  $('anEnabledChk').checked = Boolean(cfg.enabled);
  const grid = $('antinukeGrid');
  if (!grid) return;
  grid.innerHTML = ANTINUKE_KEYS.map(
    ([key, label]) => `
      <label class="toggle-chip">
        <input type="checkbox" data-an-key="${key}" ${cfg[key] ? 'checked' : ''} />
        <span>${label}</span>
      </label>
    `
  ).join('');
}

async function saveAntinukeConfig() {
  if (!state.connected || !state.activeGuildId) return setFeedback('antinukeFeedback', 'Connect first.', true);
  const updates = { enabled: $('anEnabledChk').checked };
  document.querySelectorAll('[data-an-key]').forEach((chk) => {
    updates[chk.dataset.anKey] = chk.checked;
  });
  try {
    const res = await api(`/api/guilds/${state.activeGuildId}/antinuke`, {
      method: 'POST',
      body: JSON.stringify({ updates }),
    });
    state.antinukeConfig = res.config;
    setFeedback('antinukeFeedback', 'Anti-Nuke config saved!');
  } catch (e) {
    setFeedback('antinukeFeedback', e.message, true);
  }
}

function renderTicketsConfig(data) {
  const s = data.settings || {};
  $('tkPanelChannelSelect').value = s.ticket_panel_channel_id || '';
  $('tkParentCategorySelect').value = s.ticket_parent_category_id || '';
  $('tkArchiveChannelSelect').value = s.ticket_archive_channel_id || '';
  $('tkLogChannelSelect').value = s.log_channel_id || '';
  $('tkUserCloseChk').checked = Boolean(s.ticket_allow_user_close);
  $('tkUserReopenChk').checked = Boolean(s.ticket_allow_user_reopen);

  const box = $('ticketCategoriesList');
  if (!box) return;
  const cats = data.categories || [];
  if (!cats.length) {
    box.innerHTML = '<p class="muted-label">No ticket categories yet. Add one above.</p>';
    return;
  }
  box.innerHTML = '';
  for (const c of cats) {
    const row = document.createElement('div');
    row.className = 'track-row';
    const isEnabled = c.enabled !== false && c.is_enabled !== false;
    row.innerHTML = `
      <div class="track-meta">
        <strong>${c.emoji ? escapeHtml(c.emoji) + ' ' : ''}${escapeHtml(c.name)}</strong>
        <span>${escapeHtml(c.description || '')} · ${!isEnabled ? 'Disabled' : 'Active'}</span>
      </div>
      <div class="row-actions">
        <button class="btn btn-secondary btn-sm" data-tk-toggle="${c.id}">${!isEnabled ? 'Enable' : 'Disable'}</button>
        <button class="btn btn-danger btn-sm" data-tk-del="${c.id}">Delete</button>
      </div>
    `;
    row.querySelector('[data-tk-toggle]').addEventListener('click', async () => {
      const res = await api(`/api/guilds/${state.activeGuildId}/tickets/categories`, {
        method: 'POST',
        body: JSON.stringify({ action: 'toggle', id: c.id, is_enabled: !isEnabled }),
      });
      renderTicketsConfig({ settings: s, categories: res.categories });
    });
    row.querySelector('[data-tk-del]').addEventListener('click', async () => {
      const res = await api(`/api/guilds/${state.activeGuildId}/tickets/categories`, {
        method: 'POST',
        body: JSON.stringify({ action: 'delete', id: c.id }),
      });
      renderTicketsConfig({ settings: s, categories: res.categories });
    });
    box.appendChild(row);
  }
}

async function saveTicketConfig() {
  if (!state.connected || !state.activeGuildId) return setFeedback('ticketsFeedback', 'Connect first.', true);
  try {
    await api(`/api/guilds/${state.activeGuildId}/tickets`, {
      method: 'POST',
      body: JSON.stringify({
        ticket_panel_channel_id: $('tkPanelChannelSelect').value || null,
        ticket_parent_category_id: $('tkParentCategorySelect').value || null,
        ticket_archive_channel_id: $('tkArchiveChannelSelect').value || null,
        log_channel_id: $('tkLogChannelSelect').value || null,
        ticket_allow_user_close: $('tkUserCloseChk').checked,
        ticket_allow_user_reopen: $('tkUserReopenChk').checked,
      }),
    });
    setFeedback('ticketsFeedback', 'Ticket settings saved!');
  } catch (e) {
    setFeedback('ticketsFeedback', e.message, true);
  }
}

async function addTicketCategory() {
  if (!state.connected || !state.activeGuildId) return setFeedback('ticketsFeedback', 'Connect first.', true);
  const name = $('tkCatNameInput').value.trim();
  if (!name) return setFeedback('ticketsFeedback', 'Enter a category name.', true);
  try {
    const res = await api(`/api/guilds/${state.activeGuildId}/tickets/categories`, {
      method: 'POST',
      body: JSON.stringify({
        action: 'create',
        name,
        emoji: $('tkCatEmojiInput').value.trim(),
        description: $('tkCatDescInput').value.trim() || 'Support ticket category',
      }),
    });
    $('tkCatNameInput').value = '';
    $('tkCatDescInput').value = '';
    const tk = await api(`/api/guilds/${state.activeGuildId}/tickets`).catch(() => ({ settings: {}, categories: res.categories }));
    renderTicketsConfig(tk);
    setFeedback('ticketsFeedback', 'Ticket category added!');
  } catch (e) {
    setFeedback('ticketsFeedback', e.message, true);
  }
}

async function postTicketPanelToChannel() {
  if (!state.connected || !state.activeGuildId) return setFeedback('ticketsFeedback', 'Connect first.', true);
  try {
    await api(`/api/guilds/${state.activeGuildId}/tickets/panel`, {
      method: 'POST',
      body: JSON.stringify({ channelId: $('tkPanelChannelSelect').value || '' }),
    });
    setFeedback('ticketsFeedback', 'Ticket panel posted in Discord!');
  } catch (e) {
    setFeedback('ticketsFeedback', e.message, true);
  }
}

function renderExtrasConfig(data) {
  const w = data.welcome || {};
  $('wlEnabledChk').checked = Boolean(w.enabled);
  $('wlChannelSelect').value = w.channelId || '';
  $('wlTypeSelect').value = w.welcomeType === 'text' ? 'text' : 'embed';
  $('wlTitleInput').value = w.embedTitle || '';
  $('wlTemplateInput').value = w.template || '';

  const a = data.audit || {};
  $('alEnabledChk').checked = Boolean(a.enabled);
  $('alChannelSelect').value = a.channelId || '';
  $('lvlChannelSelect').value = data.levelChannelId || '';

  const wn = data.warn || {};
  $('wnEnabledSelect').value = wn.enabled ? 'true' : 'false';
  $('wnChannelSelect').value = wn.warnChannelId || '';

  const evSet = new Set(a.events || []);
  const grid = $('auditEventsGrid');
  if (grid) {
    grid.innerHTML = AUDIT_EVENT_KEYS.map(
      ([k, label]) => `
        <label class="toggle-chip">
          <input type="checkbox" data-al-event="${k}" ${evSet.has(k) ? 'checked' : ''} />
          <span>${label}</span>
        </label>
      `
    ).join('');
  }
}

async function saveExtrasConfig() {
  if (!state.connected || !state.activeGuildId) return setFeedback('extrasFeedback', 'Connect first.', true);
  const events = [];
  document.querySelectorAll('[data-al-event]').forEach((chk) => {
    if (chk.checked) events.push(chk.dataset.alEvent);
  });
  const wType = $('wlTypeSelect').value;
  try {
    await api(`/api/guilds/${state.activeGuildId}/extras`, {
      method: 'POST',
      body: JSON.stringify({
        welcome: {
          enabled: $('wlEnabledChk').checked,
          channelId: $('wlChannelSelect').value || null,
          welcomeType: wType,
          embedEnabled: wType !== 'text',
          embedTitle: $('wlTitleInput').value.trim(),
          template: $('wlTemplateInput').value.trim(),
        },
        audit: {
          enabled: $('alEnabledChk').checked,
          channelId: $('alChannelSelect').value || null,
          events,
        },
        warn: {
          enabled: $('wnEnabledSelect').value === 'true',
          warnChannelId: $('wnChannelSelect').value || null,
        },
        levelChannelId: $('lvlChannelSelect').value || '',
      }),
    });
    setFeedback('extrasFeedback', 'Welcome, Audit, Warn & Level configs saved!');
  } catch (e) {
    setFeedback('extrasFeedback', e.message, true);
  }
}
