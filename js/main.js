import { FALLBACK_COVER, UPLOAD_KEY_STORAGE, resolveAudioUrl } from "./config.js";
import {
  createPlaylist,
  deletePlaylist,
  deleteSong,
  fetchLyrics,
  fetchPlaylists,
  updatePlaylist,
  uploadSongsWithProgress,
  verifyUploadKey,
} from "./api.js";
import { setupResizableLayout } from "./layout.js";
import { openModal } from "./modal.js";
import { escapeHtml, formatTime, parseLyrics, wait } from "./utils.js";

const state = {
  playlists: [],
  currentPlaylistId: null,
  uploadTargetPlaylistId: "my-upload",
  currentTrack: null,
  currentLyrics: { timed: true, lines: [] },
  activeLyricIndex: -1,
  seeking: false,
  lyricRequestId: 0,
  selectedFiles: [],
  uploadKey: "",
  lyricManualScrollUntil: 0,
  uploading: false,
};

const playlistListEl = document.getElementById("playlistList");
const addPlaylistBtn = document.getElementById("addPlaylistBtn");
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
const uploadPlaylistSelectEl = document.getElementById("uploadPlaylistSelect");
const uploadProgressWrapEl = document.getElementById("uploadProgressWrap");
const uploadProgressBarEl = document.getElementById("uploadProgressBar");
const uploadProgressTextEl = document.getElementById("uploadProgressText");
const uploadBtn = document.getElementById("uploadBtn");
const uploadTipEl = document.getElementById("uploadTip");
const uploadLockBtn = document.getElementById("uploadLockBtn");
const uploadLockStatusEl = document.getElementById("uploadLockStatus");
const preloaderEl = document.getElementById("preloader");
const preloaderTextEl = document.getElementById("preloaderText");
const preloaderProgressEl = document.getElementById("preloaderProgress");

const appShellEl = document.querySelector(".app-shell");
const leftResizerEl = document.getElementById("leftResizer");
const rightResizerEl = document.getElementById("rightResizer");
const leftPanelHandleBtn = document.getElementById("leftPanelHandleBtn");

const defaultNowTitle = nowTitleEl.textContent || "还没有播放歌曲";
const defaultNowArtist = nowArtistEl.textContent || "请选择歌曲开始播放";

function getPlaylistById(playlistId) {
  return state.playlists.find((item) => item.id === playlistId);
}

function getCurrentPlaylist() {
  return getPlaylistById(state.currentPlaylistId);
}

function setPreloaderProgress(percent, text) {
  const safePercent = Math.max(0, Math.min(100, percent));
  preloaderProgressEl.style.width = `${safePercent}%`;
  if (text) {
    preloaderTextEl.textContent = text;
  }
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

function setUploadProgress(percent, text) {
  const safePercent = Math.max(0, Math.min(100, Math.floor(percent)));
  uploadProgressWrapEl.hidden = false;
  uploadProgressBarEl.style.width = `${safePercent}%`;
  uploadProgressTextEl.textContent = text || `上传中 ${safePercent}%`;
}

function hideUploadProgress() {
  uploadProgressWrapEl.hidden = true;
  uploadProgressBarEl.style.width = "0%";
  uploadProgressTextEl.textContent = "上传中 0%";
}

function updateUploadButtonLabel() {
  if (state.uploading) {
    uploadBtn.textContent = "上传中...";
    return;
  }

  const target = getPlaylistById(state.uploadTargetPlaylistId);
  if (!target) {
    uploadBtn.textContent = "上传歌曲";
    return;
  }

  uploadBtn.textContent = `上传到「${target.name}」`;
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
}

function handleAuthFailure(error) {
  if (error && error.status === 401) {
    clearUploadKeyCache("密钥失效");
    return true;
  }
  return false;
}

async function verifyAndCacheUploadKey(key) {
  await verifyUploadKey(key);
  saveUploadKeyToCache(key);
}

async function showUploadKeyModal({
  title = "上传锁",
  message = "请输入上传密钥以执行该操作。",
  prefill = "",
} = {}) {
  const result = await openModal({
    title,
    message,
    fields: [
      {
        name: "upload_key",
        label: "上传密钥",
        type: "password",
        placeholder: "输入上传密钥",
        value: prefill,
        required: true,
      },
    ],
    confirmText: "解锁并缓存",
    cancelText: "取消",
    extraActions: state.uploadKey ? [{ id: "clear", text: "清除缓存" }] : [],
  });

  if (result.action === "extra:clear") {
    clearUploadKeyCache("未解锁");
    setUploadTip("已清除已缓存的上传密钥。", false);
    return false;
  }

  if (result.action !== "confirm") {
    return false;
  }

  const key = String(result.values.upload_key || "").trim();
  if (!key) {
    setUploadTip("密钥不能为空。", true);
    return false;
  }

  try {
    await verifyAndCacheUploadKey(key);
    setUploadTip("上传锁已解锁，密钥已缓存。", false);
    return true;
  } catch (error) {
    clearUploadKeyCache("解锁失败");
    setUploadTip(`密钥验证失败：${error.message}`, true);
    return false;
  }
}

async function requireUploadKey(actionText) {
  if (state.uploadKey) {
    return true;
  }

  setUploadTip(`请先输入上传密钥后再${actionText}。`, true);
  const unlocked = await showUploadKeyModal({
    title: "上传锁验证",
    message: `继续${actionText}前，请先验证上传密钥。`,
  });
  return unlocked && Boolean(state.uploadKey);
}

async function askConfirm({ title, message, confirmText = "确认", danger = false }) {
  const result = await openModal({
    title,
    message,
    confirmText,
    cancelText: "取消",
    danger,
  });
  return result.action === "confirm";
}

async function askPlaylistForm({ title, message, confirmText, name = "", description = "" }) {
  const result = await openModal({
    title,
    message,
    confirmText,
    cancelText: "取消",
    fields: [
      {
        name: "name",
        label: "歌单名称",
        placeholder: "请输入歌单名称",
        value: name,
        required: true,
      },
      {
        name: "description",
        label: "歌单简介（可选）",
        type: "textarea",
        placeholder: "可留空",
        value: description,
      },
    ],
  });

  if (result.action !== "confirm") {
    return null;
  }

  return {
    name: String(result.values.name || "").trim(),
    description: String(result.values.description || "").trim(),
  };
}

async function restoreUploadKey() {
  const cached = localStorage.getItem(UPLOAD_KEY_STORAGE);
  if (!cached) {
    setUploadLockStatus(false, "未解锁");
    return;
  }

  try {
    await verifyAndCacheUploadKey(cached);
  } catch (error) {
    if (error.status === 503) {
      clearUploadKeyCache("服务未配置");
    } else {
      clearUploadKeyCache("密钥失效");
    }
  }
}

function renderUploadPlaylistOptions() {
  if (!state.playlists.length) {
    uploadPlaylistSelectEl.innerHTML = `<option value="">暂无歌单</option>`;
    uploadPlaylistSelectEl.disabled = true;
    uploadBtn.disabled = true;
    updateUploadButtonLabel();
    return;
  }

  uploadPlaylistSelectEl.disabled = false;
  uploadBtn.disabled = false;

  const preferredId =
    state.uploadTargetPlaylistId || uploadPlaylistSelectEl.value || state.currentPlaylistId || "my-upload";

  const fallbackId =
    (getPlaylistById("my-upload") && "my-upload") || state.currentPlaylistId || state.playlists[0].id;

  const selectedId = getPlaylistById(preferredId) ? preferredId : fallbackId;
  state.uploadTargetPlaylistId = selectedId;

  uploadPlaylistSelectEl.innerHTML = state.playlists
    .map((playlist) => {
      const selected = playlist.id === selectedId ? " selected" : "";
      return `<option value="${escapeHtml(playlist.id)}"${selected}>${escapeHtml(playlist.name)}</option>`;
    })
    .join("");

  updateUploadButtonLabel();
}

function renderPlaylists() {
  playlistListEl.innerHTML = "";

  if (!state.playlists.length) {
    playlistListEl.innerHTML = `<li class="playlist-item"><p class="playlist-name">暂无歌单</p></li>`;
    return;
  }

  for (const playlist of state.playlists) {
    const item = document.createElement("li");
    item.className = `playlist-item ${playlist.id === state.currentPlaylistId ? "active" : ""}`;

    const canDelete = playlist.id !== "my-upload";
    item.innerHTML = `
      <div class="playlist-item-head" data-role="open">
        <div>
          <p class="playlist-name">${escapeHtml(playlist.name)}</p>
          <p class="playlist-count">${playlist.songs.length} 首歌曲</p>
        </div>
        <div class="playlist-actions">
          <button class="playlist-action-btn" data-action="rename" type="button">编辑</button>
          ${
            canDelete
              ? '<button class="playlist-action-btn danger" data-action="delete" type="button">删除</button>'
              : ""
          }
        </div>
      </div>
    `;

    const openEl = item.querySelector("[data-role='open']");
    openEl?.addEventListener("click", (event) => {
      if (event.target instanceof HTMLElement && event.target.closest(".playlist-action-btn")) {
        return;
      }
      state.currentPlaylistId = playlist.id;
      renderPlaylists();
      renderSongList();
    });

    const renameBtn = item.querySelector("[data-action='rename']");
    renameBtn?.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await handleRenamePlaylist(playlist);
    });

    const deleteBtn = item.querySelector("[data-action='delete']");
    deleteBtn?.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await handleDeletePlaylist(playlist);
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
      const coverUrl = resolveAudioUrl(song.cover || FALLBACK_COVER);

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
      if (Number.isNaN(index) || index < 0) {
        return;
      }
      playSong(state.currentPlaylistId, index, true);
    });
  });

  songListEl.querySelectorAll(".song-delete-btn").forEach((btnEl) => {
    btnEl.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const songId = Number.parseInt(btnEl.getAttribute("data-song-id") || "-1", 10);
      const mode = btnEl.getAttribute("data-delete-mode") || "entry";
      if (songId > 0) {
        await handleDeleteSong(songId, mode);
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
  lyricsContainerEl.scrollTop = 0;
}

function markManualLyricScroll() {
  state.lyricManualScrollUntil = Date.now() + 4500;
}

function updateLyricHighlight(currentTime) {
  if (!state.currentLyrics.timed || !state.currentLyrics.lines.length) {
    return;
  }

  let nextIndex = -1;
  for (let i = 0; i < state.currentLyrics.lines.length; i += 1) {
    if (currentTime >= state.currentLyrics.lines[i].time) {
      nextIndex = i;
    } else {
      break;
    }
  }

  if (nextIndex === state.activeLyricIndex) {
    return;
  }

  state.activeLyricIndex = nextIndex;

  const allLines = lyricsContainerEl.querySelectorAll(".lyrics-line");
  allLines.forEach((lineEl) => lineEl.classList.remove("active"));

  if (nextIndex < 0) {
    return;
  }

  const activeLine = lyricsContainerEl.querySelector(`.lyrics-line[data-index="${nextIndex}"]`);
  if (!activeLine) {
    return;
  }

  activeLine.classList.add("active");

  if (Date.now() < state.lyricManualScrollUntil) {
    return;
  }

  const containerRect = lyricsContainerEl.getBoundingClientRect();
  const lineRect = activeLine.getBoundingClientRect();
  const delta = lineRect.top - containerRect.top - containerRect.height / 2 + lineRect.height / 2;
  lyricsContainerEl.scrollTop += delta;
}

function syncNowPlaying(song) {
  nowCoverEl.src = resolveAudioUrl(song.cover || FALLBACK_COVER);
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
  nowCoverEl.src = FALLBACK_COVER;
  nowTitleEl.textContent = defaultNowTitle;
  nowArtistEl.textContent = defaultNowArtist;
  currentTimeEl.textContent = "00:00";
  totalTimeEl.textContent = "00:00";
  progressRangeEl.value = "0";
  setPlayButtonLabel();
  setLyricsStatus("待播放");
  resetLyricsView(lyricText);
  renderSongList();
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
  if (!state.currentTrack) {
    return;
  }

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
    const payload = await fetchLyrics(song.id);
    if (requestId !== state.lyricRequestId) {
      return;
    }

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
    if (requestId !== state.lyricRequestId) {
      return;
    }
    setLyricsStatus("歌词匹配失败");
    resetLyricsView("歌词请求失败，请稍后再试");
  }
}

function playSong(playlistId, songIndex, shouldAutoplay = true) {
  const playlist = getPlaylistById(playlistId);
  if (!playlist || !playlist.songs[songIndex]) {
    return;
  }

  const song = playlist.songs[songIndex];
  state.currentPlaylistId = playlistId;
  state.currentTrack = {
    playlistId,
    songIndex,
    songId: song.id,
  };

  audioEl.src = resolveAudioUrl(song.audioUrl);
  audioEl.load();
  syncNowPlaying(song);
  renderPlaylists();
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
  if (!playlist || !playlist.songs.length) {
    return;
  }

  const total = playlist.songs.length;
  const nextIndex = ((index % total) + total) % total;
  playSong(targetPlaylistId, nextIndex, true);
}

function updateSelectedFiles(files) {
  const extPattern = /\.(mp3|wav|m4a|flac|aac|ogg|opus)$/i;
  state.selectedFiles = Array.from(files || []).filter(
    (file) => file.type.startsWith("audio/") || extPattern.test(file.name)
  );
  renderSelectedFiles();
}

async function refreshPlaylists(preferredPlaylistId = null) {
  const payload = await fetchPlaylists();
  state.playlists = payload.playlists || [];

  if (!state.playlists.length) {
    state.currentPlaylistId = null;
    state.uploadTargetPlaylistId = "my-upload";
    renderPlaylists();
    renderUploadPlaylistOptions();
    resetPlayerState("暂无歌曲");
    return;
  }

  if (preferredPlaylistId && getPlaylistById(preferredPlaylistId)) {
    state.currentPlaylistId = preferredPlaylistId;
  } else if (!getPlaylistById(state.currentPlaylistId)) {
    state.currentPlaylistId = state.playlists[0].id;
  }

  if (!getPlaylistById(state.uploadTargetPlaylistId)) {
    state.uploadTargetPlaylistId =
      (getPlaylistById("my-upload") && "my-upload") || state.currentPlaylistId || state.playlists[0].id;
  }

  reconcileCurrentTrack();
  renderPlaylists();
  renderUploadPlaylistOptions();
  renderSongList();
}

async function handleUploadSongs() {
  if (!(await requireUploadKey("上传"))) {
    return;
  }

  if (!state.selectedFiles.length) {
    setUploadTip("请先选择至少一个音频文件。", true);
    return;
  }

  const targetPlaylistId =
    uploadPlaylistSelectEl.value || state.uploadTargetPlaylistId || state.currentPlaylistId || "my-upload";

  state.uploading = true;
  uploadBtn.disabled = true;
  updateUploadButtonLabel();
  setUploadProgress(0, "上传中 0%");

  try {
    const payload = await uploadSongsWithProgress({
      files: state.selectedFiles,
      artist: artistInputEl.value.trim(),
      album: albumInputEl.value.trim(),
      playlistSlug: targetPlaylistId,
      uploadKey: state.uploadKey,
      onProgress: (percent) => {
        setUploadProgress(percent, `上传中 ${percent}%`);
      },
    });

    state.selectedFiles = [];
    renderSelectedFiles();
    audioInputEl.value = "";
    setUploadProgress(100, "上传完成 100%");

    const preferredPlaylistId = payload.playlist_id || targetPlaylistId;
    await refreshPlaylists(preferredPlaylistId);
    state.currentPlaylistId = preferredPlaylistId;
    state.uploadTargetPlaylistId = preferredPlaylistId;
    renderPlaylists();
    renderUploadPlaylistOptions();

    setUploadTip(payload.message || `已上传 ${payload.count || 0} 首歌曲。`);
  } catch (error) {
    handleAuthFailure(error);
    setUploadTip(`上传失败：${error.message}`, true);
  } finally {
    await wait(280);
    hideUploadProgress();
    state.uploading = false;
    uploadBtn.disabled = false;
    updateUploadButtonLabel();
  }
}

async function handleDeleteSong(songId, mode) {
  if (!(await requireUploadKey("删除歌曲"))) {
    return;
  }

  const deleteFile = mode === "file";
  const confirmed = await askConfirm({
    title: deleteFile ? "删除歌曲与文件" : "删除歌曲条目",
    message: deleteFile
      ? "确认删除歌曲条目并删除服务器上的音频文件？"
      : "确认只删除歌曲条目（保留服务器文件）？",
    confirmText: deleteFile ? "确认删除" : "确认",
    danger: deleteFile,
  });

  if (!confirmed) {
    return;
  }

  try {
    const payload = await deleteSong(songId, deleteFile ? "file" : "entry", state.uploadKey);
    const deletedCurrent = state.currentTrack && state.currentTrack.songId === songId;
    await refreshPlaylists(state.currentPlaylistId);

    if (deletedCurrent) {
      resetPlayerState("当前歌曲已删除");
    }

    setUploadTip(payload.message || "删除成功。", false);
  } catch (error) {
    handleAuthFailure(error);
    setUploadTip(`删除失败：${error.message}`, true);
  }
}

async function handleCreatePlaylist() {
  if (!(await requireUploadKey("新建歌单"))) {
    return;
  }

  const form = await askPlaylistForm({
    title: "新建歌单",
    message: "请输入歌单名称和简介。",
    confirmText: "创建",
  });

  if (!form) {
    return;
  }

  if (!form.name) {
    setUploadTip("歌单名称不能为空。", true);
    return;
  }

  try {
    const payload = await createPlaylist(form, state.uploadKey);
    const nextId = payload.playlist_id || null;
    await refreshPlaylists(nextId);
    if (nextId) {
      state.currentPlaylistId = nextId;
      state.uploadTargetPlaylistId = nextId;
    }
    renderPlaylists();
    renderSongList();
    renderUploadPlaylistOptions();
    setUploadTip(payload.message || "歌单已创建。", false);
  } catch (error) {
    handleAuthFailure(error);
    setUploadTip(`新建歌单失败：${error.message}`, true);
  }
}

async function handleRenamePlaylist(playlist) {
  if (!playlist) {
    return;
  }

  if (!(await requireUploadKey("编辑歌单"))) {
    return;
  }

  const form = await askPlaylistForm({
    title: "编辑歌单",
    message: "修改歌单名称或简介。",
    confirmText: "保存",
    name: playlist.name || "",
    description: playlist.description || "",
  });

  if (!form) {
    return;
  }

  if (!form.name) {
    setUploadTip("歌单名称不能为空。", true);
    return;
  }

  try {
    const payload = await updatePlaylist(playlist.id, form, state.uploadKey);
    const nextId = payload.playlist_id || playlist.id;

    if (state.uploadTargetPlaylistId === playlist.id) {
      state.uploadTargetPlaylistId = nextId;
    }

    await refreshPlaylists(nextId);
    state.currentPlaylistId = nextId;
    renderPlaylists();
    renderSongList();
    renderUploadPlaylistOptions();
    setUploadTip(payload.message || "歌单已更新。", false);
  } catch (error) {
    handleAuthFailure(error);
    setUploadTip(`歌单编辑失败：${error.message}`, true);
  }
}

async function handleDeletePlaylist(playlist) {
  if (!playlist) {
    return;
  }

  if (playlist.id === "my-upload") {
    setUploadTip("“我的上传”歌单不可删除。", true);
    return;
  }

  if (!(await requireUploadKey("删除歌单"))) {
    return;
  }

  const confirmed = await askConfirm({
    title: "删除歌单",
    message: `确认删除歌单「${playlist.name}」？\n该歌单内歌曲会自动移动到“我的上传”。`,
    confirmText: "确认删除",
    danger: true,
  });

  if (!confirmed) {
    return;
  }

  try {
    const payload = await deletePlaylist(playlist.id, state.uploadKey);
    const preferredId = state.currentPlaylistId === playlist.id ? "my-upload" : state.currentPlaylistId;

    if (state.uploadTargetPlaylistId === playlist.id) {
      state.uploadTargetPlaylistId = "my-upload";
    }

    await refreshPlaylists(preferredId);
    setUploadTip(payload.message || "歌单已删除。", false);
  } catch (error) {
    handleAuthFailure(error);
    setUploadTip(`歌单删除失败：${error.message}`, true);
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

function bindEvents() {
  bindUploadDropEvents();
  bindLyricsScrollEvents();

  uploadLockBtn?.addEventListener("click", async () => {
    await showUploadKeyModal({
      title: "上传锁",
      message: state.uploadKey
        ? "上传锁当前已解锁。你可以重新输入密钥验证，或清除缓存。"
        : "上传锁当前未解锁。请输入上传密钥。",
    });
  });

  addPlaylistBtn.addEventListener("click", async () => {
    await handleCreatePlaylist();
  });

  uploadPlaylistSelectEl.addEventListener("change", () => {
    state.uploadTargetPlaylistId = uploadPlaylistSelectEl.value || state.uploadTargetPlaylistId;
    updateUploadButtonLabel();
  });

  uploadBtn.addEventListener("click", async () => {
    await handleUploadSongs();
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

export async function bootstrap() {
  setupResizableLayout({
    appShellEl,
    leftResizerEl,
    rightResizerEl,
    leftPanelHandleBtn,
  });

  nowCoverEl.src = FALLBACK_COVER;
  audioEl.volume = Number(volumeRangeEl.value);
  setPlayButtonLabel();
  setLyricsStatus("待播放");
  setUploadLockStatus(false, "未解锁");
  setUploadTip("上传后会自动匹配在线专辑封面和歌词。", false);
  resetLyricsView("播放歌曲后将自动匹配在线歌词");
  renderSelectedFiles();
  hideUploadProgress();

  setPreloaderProgress(12, "初始化播放器...");
  await wait(100);

  setPreloaderProgress(30, "读取歌单...");
  await refreshPlaylists();

  setPreloaderProgress(52, "恢复上传锁...");
  await restoreUploadKey();

  setPreloaderProgress(70, "绑定交互事件...");
  bindEvents();

  setPreloaderProgress(90, "准备完成...");
  await wait(120);

  setPreloaderProgress(100, "加载完成");
  await hidePreloader();
}

bootstrap().catch((error) => {
  setPreloaderProgress(100, `初始化失败：${error.message}`);
});
