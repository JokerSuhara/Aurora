import { withBasePath } from "./config.js";

function parseResponseText(text) {
  if (!text) {
    return {};
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    return {};
  }
}

function mergeHeaders(baseHeaders = {}, extraHeaders = {}) {
  return {
    ...baseHeaders,
    ...extraHeaders,
  };
}

export function getUploadAuthHeaders(uploadKey) {
  if (!uploadKey) {
    return {};
  }
  return {
    "X-Upload-Key": uploadKey,
  };
}

export async function apiFetch(path, options = {}) {
  const response = await fetch(withBasePath(path), options);
  if (!response.ok) {
    let message = `${response.status}`;
    try {
      const data = await response.json();
      message = data.message || message;
    } catch (error) {
      // ignore non-JSON response body
    }
    const requestError = new Error(message);
    requestError.status = response.status;
    throw requestError;
  }

  if (response.status === 204) {
    return {};
  }
  return response.json();
}

export function fetchPlaylists() {
  return apiFetch("/api/playlists");
}

export function fetchLyrics(songId) {
  return apiFetch(`/api/songs/${songId}/lyrics`);
}

export function verifyUploadKey(key) {
  return apiFetch("/api/auth/upload-key", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ key }),
  });
}

export function createPlaylist({ name, description }, uploadKey) {
  return apiFetch("/api/playlists", {
    method: "POST",
    headers: mergeHeaders({
      "Content-Type": "application/json",
    }, getUploadAuthHeaders(uploadKey)),
    body: JSON.stringify({ name, description }),
  });
}

export function updatePlaylist(playlistId, { name, description }, uploadKey) {
  return apiFetch(`/api/playlists/${encodeURIComponent(playlistId)}`, {
    method: "PUT",
    headers: mergeHeaders({
      "Content-Type": "application/json",
    }, getUploadAuthHeaders(uploadKey)),
    body: JSON.stringify({ name, description }),
  });
}

export function deletePlaylist(playlistId, uploadKey) {
  return apiFetch(`/api/playlists/${encodeURIComponent(playlistId)}`, {
    method: "DELETE",
    headers: getUploadAuthHeaders(uploadKey),
  });
}

export function deleteSong(songId, mode, uploadKey) {
  const safeMode = mode === "file" ? "file" : "entry";
  return apiFetch(`/api/songs/${songId}?mode=${safeMode}`, {
    method: "DELETE",
    headers: getUploadAuthHeaders(uploadKey),
  });
}

export function uploadSongsWithProgress({
  files,
  artist,
  album,
  playlistSlug,
  uploadKey,
  onProgress,
}) {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    for (const file of files || []) {
      formData.append("files", file);
    }
    formData.append("artist", String(artist || "").trim());
    formData.append("album", String(album || "").trim());
    formData.append("playlist_slug", String(playlistSlug || "my-upload").trim() || "my-upload");

    const xhr = new XMLHttpRequest();
    xhr.open("POST", withBasePath("/api/upload"), true);

    const authHeaders = getUploadAuthHeaders(uploadKey);
    Object.entries(authHeaders).forEach(([key, value]) => {
      xhr.setRequestHeader(key, value);
    });

    if (typeof onProgress === "function") {
      onProgress(0);
    }

    xhr.upload.addEventListener("progress", (event) => {
      if (!event.lengthComputable || typeof onProgress !== "function") {
        return;
      }
      const ratio = event.total ? event.loaded / event.total : 0;
      const percent = Math.min(95, Math.max(0, Math.round(ratio * 100)));
      onProgress(percent);
    });

    xhr.addEventListener("load", () => {
      const payload = parseResponseText(xhr.responseText);
      if (xhr.status >= 200 && xhr.status < 300) {
        if (typeof onProgress === "function") {
          onProgress(100);
        }
        resolve(payload);
        return;
      }

      const error = new Error(payload.message || `${xhr.status}`);
      error.status = xhr.status;
      reject(error);
    });

    xhr.addEventListener("error", () => {
      const error = new Error("网络错误，请检查服务器连接");
      error.status = 0;
      reject(error);
    });

    xhr.addEventListener("abort", () => {
      const error = new Error("上传已取消");
      error.status = 0;
      reject(error);
    });

    xhr.send(formData);
  });
}
