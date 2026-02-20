const fallbackCover =
  "https://images.unsplash.com/photo-1511379938547-c1f69419868d?auto=format&fit=crop&w=400&q=80";
const UPLOAD_KEY_STORAGE = "aurora_upload_key_v1";

function normalizeBasePath(rawPath) {
  const trimmed = String(rawPath || "").trim();
  if (!trimmed || trimmed === "/") return "";
  return `/${trimmed.replace(/^\/+|\/+$/g, "")}`;
}

function inferBasePath() {
  const fromDom = document.body?.dataset?.basePath || "";
  if (fromDom) return normalizeBasePath(fromDom);

  const pathname = window.location.pathname || "";
  if (pathname === "/music" || pathname.startsWith("/music/")) {
    return "/music";
  }
  return "";
}

const APP_BASE_PATH = inferBasePath();

function withBasePath(path) {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${APP_BASE_PATH}${normalized}`;
}

function resolveAudioUrl(rawUrl) {
  const url = String(rawUrl || "").trim();
  if (!url) return "";
  if (/^https?:\/\//i.test(url) || url.startsWith("blob:")) return url;
  if (APP_BASE_PATH && url.startsWith(`${APP_BASE_PATH}/`)) return url;
  if (url.startsWith("/")) return withBasePath(url);
  return `${APP_BASE_PATH}/${url.replace(/^\/+/, "")}`;
}

const state = {
  playlists: [],
  currentPlaylistId: null,
  currentTrack: null,
  currentLyrics: { timed: true, lines: [] },
  activeLyricIndex: -1,
  seeking: false,
  lyricRequestId: 0,
  selectedFiles: [],
  uploadKey: "",
  lyricManualScrollUntil: 0,
};

const playlistListEl = document.getElementById("playlistList");
const playlistTitleEl = document.getElementById("playlistTitle");
const playlistDescEl = document.getElementById("playlistDesc");
const songListEl = document.getElementById("songList");
const audioEl = document.getElementById("audioPlayer");
const nowCoverEl = document.getElementById("nowCover");
const nowTitleEl = document.getElementById("nowTitle");
const nowArtistEl = document.getElementById("nowArtist");
const lyricsContainerEl = document.getElementById("lyricsContainer");
const lyricsStatusEl = document.getElementById("lyricsStatus");
const playBtn = document.getElementById("playBtn");
const prevBtn = document.getElementById("prevBtn");
const nextBtn = document.getElementById("nextBtn");
const progressRangeEl = document.getElementById("progressRange");
const currentTimeEl = document.getElementById("currentTime");
const totalTimeEl = document.getElementById("totalTime");
const volumeRangeEl = document.getElementById("volumeRange");
const fullscreenBtn = document.getElementById("fullscreenBtn");
const audioInputEl = document.getElementById("audioInput");
const pickAudioBtn = document.getElementById("pickAudioBtn");
const uploadDropEl = document.getElementById("uploadDrop");
const selectedFilesEl = document.getElementById("selectedFiles");
const artistInputEl = document.getElementById("artistInput");
const albumInputEl = document.getElementById("albumInput");
const uploadBtn = document.getElementById("uploadBtn");
const uploadTipEl = document.getElementById("uploadTip");
const uploadKeyInputEl = document.getElementById("uploadKeyInput");
const saveUploadKeyBtn = document.getElementById("saveUploadKeyBtn");
const clearUploadKeyBtn = document.getElementById("clearUploadKeyBtn");
const uploadLockStatusEl = document.getElementById("uploadLockStatus");
const preloaderEl = document.getElementById("preloader");
const preloaderTextEl = document.getElementById("preloaderText");
const preloaderProgressEl = document.getElementById("preloaderProgress");

const defaultNowTitle = nowTitleEl.textContent || "还没有播放歌曲";
const defaultNowArtist = nowArtistEl.textContent || "请选择歌曲开始播放";

function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatTime(raw) {
  if (!Number.isFinite(raw) || raw < 0) return "00:00";
  const total = Math.floor(raw);
  const min = String(Math.floor(total / 60)).padStart(2, "0");
  const sec = String(total % 60).padStart(2, "0");
  return `${min}:${sec}`;
}

function parseTimedLrc(lrcText) {
  if (!lrcText || typeof lrcText !== "string") return [];
  const lines = lrcText.split(/\r?\n/);
  const result = [];

  for (const line of lines) {
    const matches = [...line.matchAll(/\[(\d{1,2}):(\d{1,2}(?:\.\d{1,3})?)\]/g)];
    if (!matches.length) continue;
    const text = line.replace(/\[[^\]]+\]/g, "").trim();
    for (const match of matches) {
      const min = Number.parseInt(match[1], 10);
      const sec = Number.parseFloat(match[2]);
      if (Number.isNaN(min) || Number.isNaN(sec)) continue;
      result.push({
        time: min * 60 + sec,
        text: text || "♪",
      });
    }
  }

  return result.sort((a, b) => a.time - b.time);
}

function parseLyrics(rawLyrics) {
  if (!rawLyrics || typeof rawLyrics !== "string") {
    return { timed: true, lines: [] };
  }

  const timedLines = parseTimedLrc(rawLyrics);
  if (timedLines.length) {
    return { timed: true, lines: timedLines };
  }

  const plainLines = rawLyrics
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((text) => ({ text }));
  return { timed: false, lines: plainLines };
}

function getPlaylistById(playlistId) {
  return state.playlists.find((item) => item.id === playlistId);
}

function getCurrentPlaylist() {
  return getPlaylistById(state.currentPlaylistId);
}

function getUploadAuthHeaders() {
  return state.uploadKey ? { "X-Upload-Key": state.uploadKey } : {};
}

async function apiFetch(path, options = {}) {
  const response = await fetch(withBasePath(path), options);
  if (!response.ok) {
    let message = `${response.status}`;
    try {
      const data = await response.json();
      message = data.message || message;
    } catch (error) {
      // ignore JSON parse error on non-JSON responses
    }
    const requestError = new Error(message);
    requestError.status = response.status;
    throw requestError;
  }
  if (response.status === 204) return {};
  return response.json();
}

function setPreloaderProgress(percent, text) {
  const safePercent = Math.max(0, Math.min(100, percent));
  preloaderProgressEl.style.width = `${safePercent}%`;
  if (text) preloaderTextEl.textContent = text;
}

async function hidePreloader() {
  await wait(160);
  document.body.classList.add("app-ready");
  preloaderEl.classList.add("hidden");
}

function setPlayButtonLabel() {
  playBtn.textContent = audioEl.paused ? "播放" : "暂停";
}

function setLyricsStatus(text) {
  lyricsStatusEl.textContent = text;
}

function setUploadTip(text, isError = false) {
  uploadTipEl.textContent = text;
  uploadTipEl.classList.toggle("error", isError);
}

function setUploadLockStatus(unlocked, text) {
  uploadLockStatusEl.classList.toggle("locked", !unlocked);
  uploadLockStatusEl.classList.toggle("unlocked", unlocked);
  uploadLockStatusEl.textContent = text || (unlocked ? "已解锁" : "未解锁");
}

function saveUploadKeyToCache(key) {
  state.uploadKey = key;
  localStorage.setItem(UPLOAD_KEY_STORAGE, key);
  setUploadLockStatus(true, "已解锁");
}

function clearUploadKeyCache(message = "未解锁") {
  state.uploadKey = "";
  localStorage.removeItem(UPLOAD_KEY_STORAGE);
  setUploadLockStatus(false, message);
  uploadKeyInputEl.value = "";
}

async function verifyUploadKey(key) {
  return apiFetch("/api/auth/upload-key", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ key }),
  });
}

async function restoreUploadKey() {
  const cached = localStorage.getItem(UPLOAD_KEY_STORAGE);
  if (!cached) {
    setUploadLockStatus(false, "未解锁");
    return;
  }

  try {
    await verifyUploadKey(cached);
    state.uploadKey = cached;
    setUploadLockStatus(true, "已解锁");
  } catch (error) {
    clearUploadKeyCache("密钥失效");
  }
}

async function handleUnlockUploadKey() {
  const key = uploadKeyInputEl.value.trim();
  if (!key) {
    setUploadTip("请先输入上传密钥。", true);
    return;
  }

  try {
    await verifyUploadKey(key);
    saveUploadKeyToCache(key);
    uploadKeyInputEl.value = "";
    setUploadTip("上传锁已解锁，密钥已缓存。");
  } catch (error) {
    clearUploadKeyCache("解锁失败");
    setUploadTip(`密钥验证失败：${error.message}`, true);
  }
}

function renderPlaylists() {
  playlistListEl.innerHTML = "";

  for (const playlist of state.playlists) {
    const item = document.createElement("li");
    item.className = `playlist-item ${playlist.id === state.currentPlaylistId ? "active" : ""}`;
    item.innerHTML = `
      <p class="playlist-name">${escapeHtml(playlist.name)}</p>
      <p class="playlist-count">${playlist.songs.length} 首歌曲</p>
    `;
    item.addEventListener("click", () => {
      state.currentPlaylistId = playlist.id;
      renderPlaylists();
      renderSongList();
    });
    playlistListEl.appendChild(item);
  }
}

function renderSongList() {
  const playlist = getCurrentPlaylist();
  playlistTitleEl.textContent = playlist?.name || "歌单";
  playlistDescEl.textContent = playlist?.description || "请选择歌单";

  if (!playlist || !playlist.songs.length) {
    songListEl.innerHTML = `<p class="song-empty">当前歌单为空，上传歌曲后即可播放。</p>`;
    return;
  }

  const rows = playlist.songs
    .map((song, index) => {
      const isActive =
        state.currentTrack &&
        state.currentTrack.playlistId === playlist.id &&
        state.currentTrack.songIndex === index;
      const coverUrl = resolveAudioUrl(song.cover || fallbackCover);

      return `
        <div class="song-row ${isActive ? "active" : ""}" data-index="${index}" data-song-id="${song.id}">
          <div class="song-leading">
            <span class="song-index">${String(index + 1).padStart(2, "0")}</span>
            <img class="song-cover" src="${escapeHtml(coverUrl)}" alt="cover" />
          </div>
          <div>
            <p class="song-title">${escapeHtml(song.title || "未知歌曲")}</p>
            <p class="song-artist">${escapeHtml(song.artist || "未知歌手")}</p>
          </div>
          <span class="song-album">${escapeHtml(song.album || "-")}</span>
          <div class="song-action">
            <span class="song-play-pill">${isActive ? "播放中" : "播放"}</span>
            <button class="song-delete-btn" data-song-id="${song.id}" data-delete-mode="entry" type="button">删条目</button>
            <button class="song-delete-btn danger" data-song-id="${song.id}" data-delete-mode="file" type="button">删文件</button>
          </div>
        </div>
      `;
    })
    .join("");

  songListEl.innerHTML = rows;

  songListEl.querySelectorAll(".song-row").forEach((rowEl) => {
    rowEl.addEventListener("click", (event) => {
      if (event.target instanceof HTMLElement && event.target.closest(".song-delete-btn")) {
        return;
      }
      const index = Number.parseInt(rowEl.dataset.index || "-1", 10);
      if (Number.isNaN(index) || index < 0) return;
      playSong(state.currentPlaylistId, index, true);
    });
  });

  songListEl.querySelectorAll(".song-delete-btn").forEach((btnEl) => {
    btnEl.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const songId = Number.parseInt(btnEl.getAttribute("data-song-id") || "-1", 10);
      const mode = btnEl.getAttribute("data-delete-mode") || "entry";
      if (songId > 0) {
        handleDeleteSong(songId, mode).catch(() => {
          setUploadTip("删除失败，请稍后重试。", true);
        });
      }
    });
  });
}

function renderSelectedFiles() {
  if (!state.selectedFiles.length) {
    selectedFilesEl.innerHTML = `<li class="selected-empty">暂未选择文件</li>`;
    return;
  }

  selectedFilesEl.innerHTML = state.selectedFiles
    .map((file) => `<li class="selected-item">${escapeHtml(file.name)}</li>`)
    .join("");
}

function renderLyrics(lyricsState) {
  if (!lyricsState.lines.length) {
    lyricsContainerEl.innerHTML = `<p class="lyrics-empty">没有找到可显示的歌词</p>`;
    return;
  }

  lyricsContainerEl.innerHTML = lyricsState.lines
    .map((line, index) => `<p class="lyrics-line" data-index="${index}">${escapeHtml(line.text)}</p>`)
    .join("");
}

function resetLyricsView(placeholder) {
  state.currentLyrics = { timed: true, lines: [] };
  state.activeLyricIndex = -1;
  lyricsContainerEl.innerHTML = `<p class="lyrics-empty">${escapeHtml(placeholder)}</p>`;
}

function markManualLyricScroll() {
  state.lyricManualScrollUntil = Date.now() + 4500;
}

function updateLyricHighlight(currentTime) {
  if (!state.currentLyrics.timed || !state.currentLyrics.lines.length) return;

  let nextIndex = -1;
  for (let i = 0; i < state.currentLyrics.lines.length; i += 1) {
    if (currentTime >= state.currentLyrics.lines[i].time) {
      nextIndex = i;
    } else {
      break;
    }
  }

  if (nextIndex === state.activeLyricIndex) return;
  state.activeLyricIndex = nextIndex;

  const allLines = lyricsContainerEl.querySelectorAll(".lyrics-line");
  allLines.forEach((lineEl) => lineEl.classList.remove("active"));

  if (nextIndex < 0) return;
  const activeLine = lyricsContainerEl.querySelector(`.lyrics-line[data-index="${nextIndex}"]`);
  if (!activeLine) return;
  activeLine.classList.add("active");

  if (Date.now() < state.lyricManualScrollUntil) return;
  const containerRect = lyricsContainerEl.getBoundingClientRect();
  const lineRect = activeLine.getBoundingClientRect();
  const delta = lineRect.top - containerRect.top - containerRect.height / 2 + lineRect.height / 2;
  lyricsContainerEl.scrollTop += delta;
}

function syncNowPlaying(song) {
  nowCoverEl.src = resolveAudioUrl(song.cover || fallbackCover);
  nowTitleEl.textContent = song.title || "未知歌曲";
  nowArtistEl.textContent = `${song.artist || "未知歌手"}${song.album ? ` · ${song.album}` : ""}`;
}

function resetPlayerState(lyricText = "播放歌曲后将自动匹配在线歌词") {
  try {
    audioEl.pause();
    audioEl.removeAttribute("src");
    audioEl.load();
  } catch (error) {
    // ignore unload errors in some browsers
  }

  state.currentTrack = null;
  nowCoverEl.src = fallbackCover;
  nowTitleEl.textContent = defaultNowTitle;
  nowArtistEl.textContent = defaultNowArtist;
  currentTimeEl.textContent = "00:00";
  totalTimeEl.textContent = "00:00";
  progressRangeEl.value = "0";
  setPlayButtonLabel();
  setLyricsStatus("待播放");
  resetLyricsView(lyricText);
}

function findSongLocation(songId) {
  for (const playlist of state.playlists) {
    const index = playlist.songs.findIndex((song) => song.id === songId);
    if (index >= 0) {
      return {
        playlist,
        song: playlist.songs[index],
        index,
      };
    }
  }
  return null;
}

function reconcileCurrentTrack() {
  if (!state.currentTrack) return;
  const found = findSongLocation(state.currentTrack.songId);
  if (!found) {
    resetPlayerState("当前歌曲已被删除");
    return;
  }
  state.currentTrack.playlistId = found.playlist.id;
  state.currentTrack.songIndex = found.index;
}

async function loadLyricsForSong(song) {
  state.lyricRequestId += 1;
  const requestId = state.lyricRequestId;
  setLyricsStatus("在线匹配中");
  resetLyricsView("正在在线匹配歌词...");

  try {
    const payload = await apiFetch(`/api/songs/${song.id}/lyrics`);
    if (requestId !== state.lyricRequestId) return;

    const lyricsState = parseLyrics(payload.lyrics || "");
    state.currentLyrics = lyricsState;
    state.activeLyricIndex = -1;
    if (!lyricsState.lines.length) {
      setLyricsStatus("未找到歌词");
      renderLyrics(lyricsState);
      return;
    }

    setLyricsStatus(payload.source === "cache" ? "歌词已缓存" : "在线歌词");
    renderLyrics(lyricsState);
    updateLyricHighlight(audioEl.currentTime || 0);
  } catch (error) {
    if (requestId !== state.lyricRequestId) return;
    setLyricsStatus("歌词匹配失败");
    resetLyricsView("歌词请求失败，请稍后再试");
  }
}

function playSong(playlistId, songIndex, shouldAutoplay = true) {
  const playlist = getPlaylistById(playlistId);
  if (!playlist || !playlist.songs[songIndex]) return;

  const song = playlist.songs[songIndex];
  state.currentTrack = {
    playlistId,
    songIndex,
    songId: song.id,
  };

  audioEl.src = resolveAudioUrl(song.audioUrl);
  audioEl.load();
  syncNowPlaying(song);
  renderSongList();
  loadLyricsForSong(song);

  if (shouldAutoplay) {
    audioEl.play().catch(() => {});
  }
  setPlayButtonLabel();
}

function playNext(step = 1) {
  let targetPlaylistId = state.currentPlaylistId;
  let index = 0;

  if (state.currentTrack) {
    targetPlaylistId = state.currentTrack.playlistId;
    index = state.currentTrack.songIndex + step;
  }

  const playlist = getPlaylistById(targetPlaylistId);
  if (!playlist || !playlist.songs.length) return;

  const total = playlist.songs.length;
  const nextIndex = ((index % total) + total) % total;
  playSong(targetPlaylistId, nextIndex, true);
}

function updateSelectedFiles(files) {
  state.selectedFiles = Array.from(files || []).filter((file) => file.type.startsWith("audio/"));
  renderSelectedFiles();
}

async function refreshPlaylists(preferredPlaylistId = null) {
  const payload = await apiFetch("/api/playlists");
  state.playlists = payload.playlists || [];

  if (!state.playlists.length) {
    state.currentPlaylistId = null;
    resetPlayerState("暂无歌曲");
    renderPlaylists();
    renderSongList();
    return;
  }

  if (preferredPlaylistId && getPlaylistById(preferredPlaylistId)) {
    state.currentPlaylistId = preferredPlaylistId;
  } else if (!getPlaylistById(state.currentPlaylistId)) {
    state.currentPlaylistId = state.playlists[0].id;
  }

  reconcileCurrentTrack();
  renderPlaylists();
  renderSongList();
}

async function handleUploadSongs() {
  if (!state.uploadKey) {
    setUploadTip("请先输入上传密钥解锁后再上传。", true);
    return;
  }

  if (!state.selectedFiles.length) {
    setUploadTip("请先选择至少一个音频文件。", true);
    return;
  }

  const formData = new FormData();
  for (const file of state.selectedFiles) {
    formData.append("files", file);
  }
  formData.append("artist", artistInputEl.value.trim());
  formData.append("album", albumInputEl.value.trim());
  formData.append("playlist_slug", "my-upload");

  uploadBtn.disabled = true;
  uploadBtn.textContent = "上传中...";

  try {
    const payload = await apiFetch("/api/upload", {
      method: "POST",
      headers: getUploadAuthHeaders(),
      body: formData,
    });

    state.selectedFiles = [];
    renderSelectedFiles();
    audioInputEl.value = "";
    artistInputEl.value = "";
    albumInputEl.value = "";
    setUploadTip(payload.message || `已上传 ${payload.count || 0} 首歌曲。`);
    await refreshPlaylists(payload.playlist_id || "my-upload");
  } catch (error) {
    if (error.status === 401) {
      clearUploadKeyCache("密钥失效");
    }
    setUploadTip(`上传失败：${error.message}`, true);
  } finally {
    uploadBtn.disabled = false;
    uploadBtn.textContent = "上传到“我的上传”";
  }
}

async function handleDeleteSong(songId, mode) {
  if (!state.uploadKey) {
    setUploadTip("请先输入上传密钥后再删除。", true);
    return;
  }

  const deleteFile = mode === "file";
  const confirmText = deleteFile
    ? "确认删除歌曲条目并删除服务器上的音频文件？"
    : "确认只删除歌曲条目（保留服务器文件）？";

  if (!window.confirm(confirmText)) {
    return;
  }

  try {
    const payload = await apiFetch(`/api/songs/${songId}?mode=${deleteFile ? "file" : "entry"}`, {
      method: "DELETE",
      headers: getUploadAuthHeaders(),
    });

    const deletedCurrent = state.currentTrack && state.currentTrack.songId === songId;
    await refreshPlaylists(state.currentPlaylistId);
    if (deletedCurrent) {
      resetPlayerState("当前歌曲已删除");
    }
    setUploadTip(payload.message || "删除成功。");
  } catch (error) {
    if (error.status === 401) {
      clearUploadKeyCache("密钥失效");
    }
    setUploadTip(`删除失败：${error.message}`, true);
  }
}

function bindUploadDropEvents() {
  pickAudioBtn.addEventListener("click", () => {
    audioInputEl.click();
  });

  audioInputEl.addEventListener("change", () => {
    updateSelectedFiles(audioInputEl.files);
  });

  uploadDropEl.addEventListener("dragover", (event) => {
    event.preventDefault();
    uploadDropEl.classList.add("drag-over");
  });

  uploadDropEl.addEventListener("dragleave", () => {
    uploadDropEl.classList.remove("drag-over");
  });

  uploadDropEl.addEventListener("drop", (event) => {
    event.preventDefault();
    uploadDropEl.classList.remove("drag-over");
    updateSelectedFiles(event.dataTransfer.files);
  });
}

function bindLyricsScrollEvents() {
  const mark = () => markManualLyricScroll();
  lyricsContainerEl.addEventListener("wheel", mark, { passive: true });
  lyricsContainerEl.addEventListener("touchstart", mark, { passive: true });
  lyricsContainerEl.addEventListener("mousedown", mark);
}

function bindUploadLockEvents() {
  saveUploadKeyBtn.addEventListener("click", () => {
    handleUnlockUploadKey().catch(() => {
      setUploadTip("密钥验证失败，请稍后重试。", true);
    });
  });

  uploadKeyInputEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      handleUnlockUploadKey().catch(() => {
        setUploadTip("密钥验证失败，请稍后重试。", true);
      });
    }
  });

  clearUploadKeyBtn.addEventListener("click", () => {
    clearUploadKeyCache("未解锁");
    setUploadTip("已清除已缓存的上传密钥。");
  });
}

function bindEvents() {
  bindUploadDropEvents();
  bindLyricsScrollEvents();
  bindUploadLockEvents();

  uploadBtn.addEventListener("click", () => {
    handleUploadSongs().catch(() => {
      setUploadTip("上传失败，请稍后重试。", true);
    });
  });

  playBtn.addEventListener("click", () => {
    if (!state.currentTrack) {
      const playlist = getCurrentPlaylist();
      if (playlist && playlist.songs.length) {
        playSong(playlist.id, 0, true);
      }
      return;
    }

    if (audioEl.paused) {
      audioEl.play().catch(() => {});
    } else {
      audioEl.pause();
    }
  });

  prevBtn.addEventListener("click", () => playNext(-1));
  nextBtn.addEventListener("click", () => playNext(1));

  progressRangeEl.addEventListener("input", () => {
    state.seeking = true;
    const duration = audioEl.duration || 0;
    const percent = Number(progressRangeEl.value) / 1000;
    const nextTime = duration * percent;
    currentTimeEl.textContent = formatTime(nextTime);
  });

  progressRangeEl.addEventListener("change", () => {
    const duration = audioEl.duration || 0;
    const percent = Number(progressRangeEl.value) / 1000;
    audioEl.currentTime = duration * percent;
    state.seeking = false;
  });

  volumeRangeEl.addEventListener("input", () => {
    audioEl.volume = Number(volumeRangeEl.value);
  });

  fullscreenBtn.addEventListener("click", () => {
    document.body.classList.toggle("player-fullscreen");
    fullscreenBtn.textContent = document.body.classList.contains("player-fullscreen")
      ? "退出播放页"
      : "播放页";
  });

  audioEl.addEventListener("loadedmetadata", () => {
    totalTimeEl.textContent = formatTime(audioEl.duration);
    currentTimeEl.textContent = "00:00";
    progressRangeEl.value = "0";
  });

  audioEl.addEventListener("timeupdate", () => {
    if (!state.seeking) {
      const duration = audioEl.duration || 0;
      const percent = duration ? (audioEl.currentTime / duration) * 1000 : 0;
      progressRangeEl.value = String(Math.floor(percent));
      currentTimeEl.textContent = formatTime(audioEl.currentTime);
    }
    updateLyricHighlight(audioEl.currentTime);
  });

  audioEl.addEventListener("play", setPlayButtonLabel);
  audioEl.addEventListener("pause", setPlayButtonLabel);
  audioEl.addEventListener("ended", () => playNext(1));
}

async function bootstrap() {
  nowCoverEl.src = fallbackCover;
  audioEl.volume = Number(volumeRangeEl.value);
  setPlayButtonLabel();
  setLyricsStatus("待播放");
  setUploadTip("上传后会自动出现在“我的上传”歌单中。");
  resetLyricsView("播放歌曲后将自动匹配在线歌词");

  setPreloaderProgress(12, "初始化播放器...");
  await wait(120);

  setPreloaderProgress(32, "加载歌单...");
  await refreshPlaylists();

  setPreloaderProgress(56, "恢复上传锁...");
  await restoreUploadKey();

  setPreloaderProgress(74, "绑定交互事件...");
  bindEvents();

  setPreloaderProgress(92, "准备完成...");
  await wait(120);

  setPreloaderProgress(100, "加载完成");
  await hidePreloader();
}

bootstrap().catch((error) => {
  setPreloaderProgress(100, `初始化失败：${error.message}`);
});
