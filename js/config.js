export const FALLBACK_COVER =
  "https://images.unsplash.com/photo-1511379938547-c1f69419868d?auto=format&fit=crop&w=400&q=80";

export const UPLOAD_KEY_STORAGE = "aurora_upload_key_v1";

function normalizeBasePath(rawPath) {
  const trimmed = String(rawPath || "").trim();
  if (!trimmed || trimmed === "/") {
    return "";
  }
  return `/${trimmed.replace(/^\/+|\/+$/g, "")}`;
}

function inferBasePath() {
  const fromDom = document.body?.dataset?.basePath || "";
  if (fromDom) {
    return normalizeBasePath(fromDom);
  }

  const pathname = window.location.pathname || "";
  if (pathname === "/music" || pathname.startsWith("/music/")) {
    return "/music";
  }

  return "";
}

export const APP_BASE_PATH = inferBasePath();

export function withBasePath(path) {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${APP_BASE_PATH}${normalized}`;
}

export function resolveAudioUrl(rawUrl) {
  const url = String(rawUrl || "").trim();
  if (!url) {
    return "";
  }
  if (/^https?:\/\//i.test(url) || url.startsWith("blob:")) {
    return url;
  }
  if (APP_BASE_PATH && url.startsWith(`${APP_BASE_PATH}/`)) {
    return url;
  }
  if (url.startsWith("/")) {
    return withBasePath(url);
  }
  return `${APP_BASE_PATH}/${url.replace(/^\/+/, "")}`;
}
