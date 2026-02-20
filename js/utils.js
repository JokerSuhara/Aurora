export function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatTime(raw) {
  if (!Number.isFinite(raw) || raw < 0) {
    return "00:00";
  }

  const total = Math.floor(raw);
  const min = String(Math.floor(total / 60)).padStart(2, "0");
  const sec = String(total % 60).padStart(2, "0");
  return `${min}:${sec}`;
}

function parseTimedLrc(lrcText) {
  if (!lrcText || typeof lrcText !== "string") {
    return [];
  }

  const lines = lrcText.split(/\r?\n/);
  const result = [];

  for (const line of lines) {
    const matches = [...line.matchAll(/\[(\d{1,2}):(\d{1,2}(?:\.\d{1,3})?)\]/g)];
    if (!matches.length) {
      continue;
    }

    const text = line.replace(/\[[^\]]+\]/g, "").trim();
    for (const match of matches) {
      const min = Number.parseInt(match[1], 10);
      const sec = Number.parseFloat(match[2]);
      if (Number.isNaN(min) || Number.isNaN(sec)) {
        continue;
      }
      result.push({
        time: min * 60 + sec,
        text: text || "♪",
      });
    }
  }

  return result.sort((a, b) => a.time - b.time);
}

export function parseLyrics(rawLyrics) {
  if (!rawLyrics || typeof rawLyrics !== "string") {
    return { timed: true, lines: [] };
  }

  const timedLines = parseTimedLrc(rawLyrics);
  if (timedLines.length) {
    return {
      timed: true,
      lines: timedLines,
    };
  }

  const plainLines = rawLyrics
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((text) => ({ text }));

  return {
    timed: false,
    lines: plainLines,
  };
}
