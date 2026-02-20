import argparse
import base64
import cgi
import hmac
import json
import mimetypes
import os
import re
import sqlite3
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

try:
    import requests
except ImportError:  # pragma: no cover
    requests = None


ROOT_DIR = Path(__file__).resolve().parent
DATA_DIR = ROOT_DIR / "data"
SONGS_DIR = ROOT_DIR / "songs"
DB_PATH = DATA_DIR / "library.db"
FALLBACK_COVER = (
    "https://images.unsplash.com/photo-1511379938547-c1f69419868d?auto=format&fit=crop&w=400&q=80"
)

SEED_PLAYLISTS = [
    {
        "slug": "fresh-morning",
        "name": "清晨轻听",
        "description": "轻盈旋律，适合通勤和专注。",
        "sort_order": 1,
    },
    {
        "slug": "night-drive",
        "name": "夜色行驶",
        "description": "更沉浸的氛围，适合夜晚放空。",
        "sort_order": 2,
    },
    {
        "slug": "my-upload",
        "name": "我的上传",
        "description": "上传后的歌曲会保存在这里。",
        "sort_order": 3,
    },
]

SEED_SONGS = [
    {
        "playlist_slug": "fresh-morning",
        "title": "SoundHelix Song 1",
        "artist": "SoundHelix",
        "album": "Morning Focus",
        "cover": "https://images.unsplash.com/photo-1493225457124-a3eb161ffa5f?auto=format&fit=crop&w=400&q=80",
        "audio_url": "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3",
    },
    {
        "playlist_slug": "fresh-morning",
        "title": "SoundHelix Song 2",
        "artist": "SoundHelix",
        "album": "Light Moves",
        "cover": "https://images.unsplash.com/photo-1459749411175-04bf5292ceea?auto=format&fit=crop&w=400&q=80",
        "audio_url": "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-2.mp3",
    },
    {
        "playlist_slug": "night-drive",
        "title": "SoundHelix Song 3",
        "artist": "SoundHelix",
        "album": "Night Glow",
        "cover": "https://images.unsplash.com/photo-1470225620780-dba8ba36b745?auto=format&fit=crop&w=400&q=80",
        "audio_url": "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-3.mp3",
    },
    {
        "playlist_slug": "night-drive",
        "title": "SoundHelix Song 4",
        "artist": "SoundHelix",
        "album": "After Hours",
        "cover": "https://images.unsplash.com/photo-1415201364774-f6f0bb35f28f?auto=format&fit=crop&w=400&q=80",
        "audio_url": "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-4.mp3",
    },
]

LYRICS_GET_ENDPOINT = "https://lrclib.net/api/get"
LYRICS_SEARCH_ENDPOINT = "https://lrclib.net/api/search"
NETEASE_SEARCH_ENDPOINT = "https://music.163.com/api/search/get/web"
NETEASE_LYRIC_ENDPOINT = "https://music.163.com/api/song/lyric"
NETEASE_SONG_DETAIL_ENDPOINT = "https://music.163.com/api/song/detail/"
QQ_SEARCH_ENDPOINT = (
    "https://c.y.qq.com/soso/fcgi-bin/client_search_cp"
    "?ct=24&qqmusic_ver=1298&new_json=1&remoteplace=txt.yqq.song&t=0&aggr=1"
    "&cr=1&catZhida=1&lossless=0&flag_qc=0&p=1&n=8&g_tk=5381&loginUin=0&hostUin=0"
    "&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0"
)
QQ_LYRIC_ENDPOINT = "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg"
BASE_PATH = ""
UPLOAD_LOCK_KEY = ""


def normalize_base_path(raw_path: str) -> str:
    value = (raw_path or "").strip()
    if not value or value == "/":
        return ""
    return f"/{value.strip('/')}"


def apply_base_path(path: str) -> str:
    if re.match(r"^https?://", path):
        return path
    if not path.startswith("/"):
        path = f"/{path}"
    if BASE_PATH and path.startswith("/media/"):
        return f"{BASE_PATH}{path}"
    return path


def resolve_songs_dir(raw_dir: str) -> Path:
    value = (raw_dir or "").strip()
    if not value:
        return (ROOT_DIR / "songs").resolve()
    path = Path(value).expanduser()
    if not path.is_absolute():
        path = ROOT_DIR / path
    return path.resolve()


def normalize_upload_key(raw_key: str) -> str:
    return (raw_key or "").strip()


def slugify_name(name: str) -> str:
    ascii_name = (name or "").encode("ascii", errors="ignore").decode("ascii").lower()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_name).strip("-")
    return slug or "playlist"


def ensure_unique_playlist_slug(conn: sqlite3.Connection, desired_slug: str, exclude_id: int | None = None) -> str:
    base = slugify_name(desired_slug)
    slug = base
    idx = 2
    while True:
        if exclude_id is None:
            row = conn.execute("SELECT id FROM playlists WHERE slug = ?", (slug,)).fetchone()
        else:
            row = conn.execute(
                "SELECT id FROM playlists WHERE slug = ? AND id != ?",
                (slug, exclude_id),
            ).fetchone()
        if not row:
            return slug
        slug = f"{base}-{idx}"
        idx += 1


def normalize_cover_url(url: str) -> str:
    value = str(url or "").strip()
    if not value:
        return ""
    if value.startswith("//"):
        value = f"https:{value}"
    if "100x100bb" in value:
        value = value.replace("100x100bb", "600x600bb")
    return value


def is_placeholder_cover(url: str) -> bool:
    value = normalize_cover_url(url)
    if not value:
        return True
    if value == FALLBACK_COVER:
        return True
    return "photo-1511379938547-c1f69419868d" in value


def get_connection() -> sqlite3.Connection:
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def init_storage() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    SONGS_DIR.mkdir(parents=True, exist_ok=True)

    with get_connection() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS playlists (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                slug TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                sort_order INTEGER DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS songs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                playlist_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                artist TEXT DEFAULT '',
                album TEXT DEFAULT '',
                cover TEXT DEFAULT '',
                audio_url TEXT NOT NULL,
                lyrics TEXT DEFAULT '',
                lyrics_status TEXT DEFAULT 'pending',
                lyrics_checked_at TEXT DEFAULT '',
                source TEXT DEFAULT 'seed',
                created_at TEXT NOT NULL,
                FOREIGN KEY (playlist_id) REFERENCES playlists (id)
            );
            """
        )

        columns = {row["name"] for row in conn.execute("PRAGMA table_info(songs)").fetchall()}
        if "lyrics_status" not in columns:
            conn.execute("ALTER TABLE songs ADD COLUMN lyrics_status TEXT DEFAULT 'pending'")
        if "lyrics_checked_at" not in columns:
            conn.execute("ALTER TABLE songs ADD COLUMN lyrics_checked_at TEXT DEFAULT ''")

        for playlist in SEED_PLAYLISTS:
            conn.execute(
                """
                INSERT INTO playlists (slug, name, description, sort_order)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(slug) DO UPDATE SET
                    name = excluded.name,
                    description = excluded.description,
                    sort_order = excluded.sort_order
                """,
                (
                    playlist["slug"],
                    playlist["name"],
                    playlist["description"],
                    playlist["sort_order"],
                ),
            )

        seeded = conn.execute("SELECT COUNT(*) AS count FROM songs WHERE source = 'seed'").fetchone()[
            "count"
        ]
        if seeded == 0:
            playlist_id_map = {
                row["slug"]: row["id"]
                for row in conn.execute("SELECT id, slug FROM playlists").fetchall()
            }
            now = datetime.utcnow().isoformat()
            for song in SEED_SONGS:
                conn.execute(
                    """
                    INSERT INTO songs (
                        playlist_id, title, artist, album, cover, audio_url, lyrics, lyrics_status, lyrics_checked_at, source, created_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, '', 'pending', '', 'seed', ?)
                    """,
                    (
                        playlist_id_map[song["playlist_slug"]],
                        song["title"],
                        song["artist"],
                        song["album"],
                        song["cover"],
                        song["audio_url"],
                        now,
                    ),
                )

        conn.commit()


def list_playlists() -> list:
    with get_connection() as conn:
        playlists = conn.execute(
            "SELECT id, slug, name, description FROM playlists ORDER BY sort_order ASC, id ASC"
        ).fetchall()
        songs = conn.execute(
            """
            SELECT id, playlist_id, title, artist, album, cover, audio_url
            FROM songs
            ORDER BY datetime(created_at) ASC, id ASC
            """
        ).fetchall()

        cover_updates: list[tuple[str, int]] = []
        normalized_songs = []
        for song in songs:
            cover = str(song["cover"] or "").strip()
            if is_placeholder_cover(cover):
                matched_cover = fetch_online_cover(song["title"], song["artist"], song["album"])
                if matched_cover:
                    cover = matched_cover
                    if cover != str(song["cover"] or "").strip():
                        cover_updates.append((cover, song["id"]))
            normalized_songs.append(
                {
                    "id": song["id"],
                    "playlist_id": song["playlist_id"],
                    "title": song["title"],
                    "artist": song["artist"],
                    "album": song["album"],
                    "cover": cover,
                    "audio_url": song["audio_url"],
                }
            )

        if cover_updates:
            conn.executemany("UPDATE songs SET cover = ? WHERE id = ?", cover_updates)
            conn.commit()

    songs_by_playlist = {}
    for song in normalized_songs:
        songs_by_playlist.setdefault(song["playlist_id"], []).append(
            {
                "id": song["id"],
                "title": song["title"],
                "artist": song["artist"],
                "album": song["album"],
                "cover": song["cover"] or FALLBACK_COVER,
                "audioUrl": apply_base_path(song["audio_url"]),
            }
        )

    result = []
    for playlist in playlists:
        result.append(
            {
                "id": playlist["slug"],
                "name": playlist["name"],
                "description": playlist["description"],
                "songs": songs_by_playlist.get(playlist["id"], []),
            }
        )
    return result


def sanitize_filename(filename: str) -> str:
    cleaned = Path(filename).name
    cleaned = re.sub(r"[^0-9A-Za-z._-]+", "_", cleaned).strip("._")
    return cleaned or f"track_{uuid.uuid4().hex[:8]}.mp3"


def song_title_from_filename(filename: str) -> str:
    stem = Path(filename).stem.replace("_", " ").strip()
    return stem or "未命名歌曲"


def infer_artist_and_title(filename: str) -> tuple[str, str]:
    stem = Path(filename).stem.replace("_", " ").strip()
    if " - " in stem:
        first, second = stem.split(" - ", 1)
        artist = first.strip()
        title = second.strip()
        if artist and title:
            return artist, title
    return "", song_title_from_filename(filename)


def parse_json_or_jsonp(raw_text: str):
    text = str(raw_text or "").strip()
    if not text:
        return {}

    try:
        return json.loads(text)
    except Exception:
        match = re.match(r"^\s*[\w$]+\((.*)\)\s*;?\s*$", text, re.DOTALL)
        if not match:
            raise
        return json.loads(match.group(1))


def request_text(url: str, headers: dict | None = None) -> str:
    base_headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AuroraPlayer/1.0",
        "Accept": "application/json, text/plain, */*",
    }
    final_headers = {**base_headers, **(headers or {})}

    if requests is not None:
        response = requests.get(url, headers=final_headers, timeout=6)
        response.raise_for_status()
        response.encoding = response.encoding or "utf-8"
        return response.text

    request = urllib.request.Request(url, headers=final_headers)
    with urllib.request.urlopen(request, timeout=6) as response:
        charset = response.headers.get_content_charset() or "utf-8"
        return response.read().decode(charset, errors="replace")


def request_json(url: str, headers: dict | None = None):
    raw_text = request_text(url, headers=headers)
    return parse_json_or_jsonp(raw_text)


def normalize_lyrics_text(raw_lyrics: str) -> str:
    text = str(raw_lyrics or "").replace("\\r\\n", "\n").replace("\\n", "\n").strip()
    if not text:
        return ""

    if "[" in text and "]" in text:
        return text

    if re.fullmatch(r"[A-Za-z0-9+/=\r\n]+", text) and len(text) > 40:
        try:
            decoded = base64.b64decode(text).decode("utf-8", errors="ignore").strip()
            decoded = decoded.replace("\\r\\n", "\n").replace("\\n", "\n")
            if decoded:
                return decoded
        except Exception:
            pass

    return text


def keyword_score(expected: str, actual: str) -> int:
    expected_lower = str(expected or "").strip().lower()
    actual_lower = str(actual or "").strip().lower()
    if not expected_lower or not actual_lower:
        return 0

    if expected_lower == actual_lower:
        return 4
    if expected_lower in actual_lower or actual_lower in expected_lower:
        return 3

    score = 0
    tokens = [token for token in re.split(r"\s+", expected_lower) if len(token) >= 2]
    for token in tokens:
        if token in actual_lower:
            score += 1
    return score


def score_track_match(
    title: str,
    artist: str,
    album: str,
    candidate_title: str,
    candidate_artist: str,
    candidate_album: str,
) -> int:
    score = 0
    score += keyword_score(title, candidate_title) * 3
    score += keyword_score(artist, candidate_artist) * 2
    score += keyword_score(album, candidate_album)
    return score


def search_netease_tracks(title: str, artist: str, album: str) -> list[dict]:
    search_parts = [artist or "", title or "", album or ""]
    search_term = " ".join(part.strip() for part in search_parts if part and str(part).strip())
    if not search_term:
        return []

    query = urllib.parse.urlencode(
        {
            "csrf_token": "",
            "s": search_term,
            "type": 1,
            "offset": 0,
            "limit": 8,
        }
    )
    url = f"{NETEASE_SEARCH_ENDPOINT}?{query}"

    headers = {
        "Referer": "https://music.163.com/",
        "Origin": "https://music.163.com",
    }

    try:
        payload = request_json(url, headers=headers)
        songs = ((payload or {}).get("result") or {}).get("songs") or []
        candidates = []
        for item in songs:
            if not isinstance(item, dict):
                continue
            album_info = item.get("album") or {}
            artists_info = item.get("artists") or []
            artist_name = "/".join(
                str(artist_item.get("name") or "").strip()
                for artist_item in artists_info
                if isinstance(artist_item, dict)
            )
            album_name = str(album_info.get("name") or "").strip()
            cover = normalize_cover_url(album_info.get("picUrl") or "")
            candidate_title = str(item.get("name") or "").strip()
            score = score_track_match(title, artist, album, candidate_title, artist_name, album_name)
            candidates.append(
                {
                    "score": score,
                    "song_id": str(item.get("id") or "").strip(),
                    "title": candidate_title,
                    "artist": artist_name,
                    "album": album_name,
                    "cover": cover,
                }
            )
        candidates.sort(key=lambda candidate: candidate.get("score", 0), reverse=True)
        return candidates
    except Exception:
        return []


def search_qq_tracks(title: str, artist: str, album: str) -> list[dict]:
    search_parts = [artist or "", title or "", album or ""]
    search_term = " ".join(part.strip() for part in search_parts if part and str(part).strip())
    if not search_term:
        return []

    encoded_term = urllib.parse.quote(search_term)
    url = f"{QQ_SEARCH_ENDPOINT}&w={encoded_term}"
    headers = {
        "Referer": "https://y.qq.com/",
        "Origin": "https://y.qq.com",
    }

    try:
        payload = request_json(url, headers=headers)
        songs = (((payload or {}).get("data") or {}).get("song") or {}).get("list") or []
        candidates = []
        for item in songs:
            if not isinstance(item, dict):
                continue

            singers = item.get("singer") or []
            artist_name = "/".join(
                str(singer.get("name") or "").strip()
                for singer in singers
                if isinstance(singer, dict)
            )
            album_name = str(item.get("albumname") or "").strip()
            album_mid = str(item.get("albummid") or "").strip()
            cover = ""
            if album_mid:
                cover = f"https://y.gtimg.cn/music/photo_new/T002R800x800M000{album_mid}.jpg"
            candidate_title = str(item.get("songname") or "").strip()
            score = score_track_match(title, artist, album, candidate_title, artist_name, album_name)
            candidates.append(
                {
                    "score": score,
                    "song_mid": str(item.get("songmid") or "").strip(),
                    "title": candidate_title,
                    "artist": artist_name,
                    "album": album_name,
                    "cover": normalize_cover_url(cover),
                }
            )
        candidates.sort(key=lambda candidate: candidate.get("score", 0), reverse=True)
        return candidates
    except Exception:
        return []


def extract_lyrics(payload) -> str:
    if not isinstance(payload, dict):
        return ""
    synced = str(payload.get("syncedLyrics") or "").strip()
    plain = str(payload.get("plainLyrics") or "").strip()
    return synced or plain


def fetch_lrclib_lyrics(title: str, artist: str) -> str:
    if not title:
        return ""

    query = urllib.parse.urlencode(
        {
            "track_name": title,
            "artist_name": artist or "",
        }
    )

    try:
        payload = request_json(f"{LYRICS_GET_ENDPOINT}?{query}")
        lyrics = extract_lyrics(payload)
        if lyrics:
            return lyrics
    except Exception:
        pass

    try:
        payload = request_json(f"{LYRICS_SEARCH_ENDPOINT}?{query}")
        if not isinstance(payload, list):
            return ""

        best_lyrics = ""
        best_score = -1
        for item in payload:
            lyrics = extract_lyrics(item)
            if not lyrics:
                continue
            score = score_track_match(
                title,
                artist,
                "",
                item.get("trackName") or "",
                item.get("artistName") or "",
                "",
            )
            if score > best_score:
                best_lyrics = lyrics
                best_score = score
        return best_lyrics
    except Exception:
        return ""


def fetch_netease_lyrics(title: str, artist: str, album: str = "") -> str:
    candidates = search_netease_tracks(title, artist, album)
    headers = {
        "Referer": "https://music.163.com/",
        "Origin": "https://music.163.com",
    }
    for candidate in candidates[:3]:
        song_id = str(candidate.get("song_id") or "").strip()
        if not song_id:
            continue
        query = urllib.parse.urlencode(
            {
                "id": song_id,
                "lv": -1,
                "kv": -1,
                "tv": -1,
            }
        )
        url = f"{NETEASE_LYRIC_ENDPOINT}?{query}"
        try:
            payload = request_json(url, headers=headers)
            lyrics = normalize_lyrics_text(((payload or {}).get("lrc") or {}).get("lyric") or "")
            if lyrics:
                return lyrics
        except Exception:
            continue
    return ""


def fetch_qq_lyrics(title: str, artist: str, album: str = "") -> str:
    candidates = search_qq_tracks(title, artist, album)
    headers = {
        "Referer": "https://y.qq.com/",
        "Origin": "https://y.qq.com",
    }
    for candidate in candidates[:3]:
        song_mid = str(candidate.get("song_mid") or "").strip()
        if not song_mid:
            continue
        query = urllib.parse.urlencode(
            {
                "songmid": song_mid,
                "format": "json",
                "nobase64": 1,
                "g_tk": 5381,
                "songtype": 0,
                "loginUin": 0,
                "hostUin": 0,
                "inCharset": "utf8",
                "outCharset": "utf-8",
                "platform": "yqq.json",
                "needNewCode": 0,
            }
        )
        url = f"{QQ_LYRIC_ENDPOINT}?{query}"
        try:
            payload = request_json(url, headers=headers)
            lyrics = normalize_lyrics_text((payload or {}).get("lyric") or "")
            if lyrics:
                return lyrics
        except Exception:
            continue
    return ""


def fetch_netease_song_detail(song_id: str) -> dict:
    safe_song_id = str(song_id or "").strip()
    if not safe_song_id:
        return {}

    query = urllib.parse.urlencode(
        {
            "id": safe_song_id,
            "ids": f"[{safe_song_id}]",
        }
    )
    url = f"{NETEASE_SONG_DETAIL_ENDPOINT}?{query}"
    headers = {
        "Referer": "https://music.163.com/",
        "Origin": "https://music.163.com",
    }
    try:
        payload = request_json(url, headers=headers)
        songs = (payload or {}).get("songs") or []
        if isinstance(songs, list) and songs:
            item = songs[0]
            if isinstance(item, dict):
                return item
    except Exception:
        return {}
    return {}


def fetch_netease_cover(title: str, artist: str, album: str) -> str:
    candidates = search_netease_tracks(title, artist, album)
    for candidate in candidates[:5]:
        song_id = str(candidate.get("song_id") or "").strip()
        if song_id:
            detail = fetch_netease_song_detail(song_id)
            detail_album = detail.get("album") or {}
            detail_cover = normalize_cover_url(
                detail_album.get("picUrl")
                or detail_album.get("blurPicUrl")
                or ""
            )
            if detail_cover:
                return detail_cover

        cover = normalize_cover_url(candidate.get("cover") or "")
        if cover:
            return cover
    return ""


def fetch_qq_cover(title: str, artist: str, album: str) -> str:
    candidates = search_qq_tracks(title, artist, album)
    for candidate in candidates:
        cover = normalize_cover_url(candidate.get("cover") or "")
        if cover:
            return cover
    return ""


def fetch_itunes_cover(title: str, artist: str, album: str) -> str:
    query_parts = [artist or "", title or "", album or ""]
    search_term = " ".join(part.strip() for part in query_parts if part and str(part).strip())
    if not search_term:
        return ""

    encoded = urllib.parse.quote(search_term)
    url = f"https://itunes.apple.com/search?term={encoded}&media=music&entity=song&limit=5"

    try:
        payload = request_json(url)
        if not isinstance(payload, dict):
            return ""
        items = payload.get("results")
        if not isinstance(items, list):
            return ""

        best_url = ""
        best_score = -1
        for item in items:
            if not isinstance(item, dict):
                continue
            artwork = normalize_cover_url(item.get("artworkUrl100") or item.get("artworkUrl60") or "")
            if not artwork:
                continue

            score = score_track_match(
                title,
                artist,
                album,
                item.get("trackName") or "",
                item.get("artistName") or "",
                item.get("collectionName") or "",
            )
            if score > best_score:
                best_score = score
                best_url = artwork

        return best_url
    except Exception:
        return ""


def fetch_online_lyrics(title: str, artist: str, album: str = "") -> str:
    for resolver in (fetch_netease_lyrics, fetch_qq_lyrics):
        lyrics = resolver(title, artist, album)
        if lyrics:
            return lyrics
    return fetch_lrclib_lyrics(title, artist)


def fetch_online_cover(title: str, artist: str, album: str) -> str:
    for resolver in (fetch_netease_cover, fetch_qq_cover, fetch_itunes_cover):
        cover = resolver(title, artist, album)
        if cover:
            return cover
    return ""


class MusicRequestHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT_DIR), **kwargs)

    def send_json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        if not raw:
            return {}
        try:
            payload = json.loads(raw.decode("utf-8"))
            if isinstance(payload, dict):
                return payload
            return {}
        except Exception:
            return {}

    def check_upload_key(self, provided_key: str) -> bool:
        if not UPLOAD_LOCK_KEY:
            return False
        return hmac.compare_digest(str(provided_key or "").strip(), UPLOAD_LOCK_KEY)

    def require_upload_key(self) -> bool:
        if not UPLOAD_LOCK_KEY:
            self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"message": "服务器未配置上传密钥"})
            return False

        provided = self.headers.get("X-Upload-Key", "")
        if not self.check_upload_key(provided):
            self.send_json(HTTPStatus.UNAUTHORIZED, {"message": "上传密钥错误"})
            return False
        return True

    def redirect(self, location: str) -> None:
        self.send_response(HTTPStatus.MOVED_PERMANENTLY)
        self.send_header("Location", location)
        self.end_headers()

    def strip_base_path(self, path: str) -> str | None:
        if not BASE_PATH:
            return path
        if path == BASE_PATH:
            return "/"
        if path.startswith(f"{BASE_PATH}/"):
            return path[len(BASE_PATH) :]
        return None

    def call_static_handler(self, relative_path: str, query: str) -> None:
        original_path = self.path
        self.path = f"{relative_path}{('?' + query) if query else ''}"
        try:
            super().do_GET()
        finally:
            self.path = original_path

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        raw_path = parsed.path

        if BASE_PATH and raw_path == "/":
            self.redirect(f"{BASE_PATH}/")
            return

        if BASE_PATH and raw_path == BASE_PATH:
            self.redirect(f"{BASE_PATH}/")
            return

        path = self.strip_base_path(raw_path)
        if path is None:
            self.send_json(HTTPStatus.NOT_FOUND, {"message": "Not Found"})
            return

        if path == "/api/health":
            self.send_json(HTTPStatus.OK, {"ok": True})
            return

        if path == "/api/playlists":
            self.send_json(HTTPStatus.OK, {"playlists": list_playlists()})
            return

        match = re.match(r"^/api/songs/(\d+)/lyrics$", path)
        if match:
            self.handle_song_lyrics(int(match.group(1)))
            return

        if path.startswith("/media/"):
            self.serve_media_file(path)
            return

        self.call_static_handler(path, parsed.query)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = self.strip_base_path(parsed.path)
        if path is None:
            self.send_json(HTTPStatus.NOT_FOUND, {"message": "Not Found"})
            return

        if path == "/api/auth/upload-key":
            self.handle_verify_upload_key()
            return

        if path == "/api/playlists":
            self.handle_create_playlist()
            return

        if path == "/api/upload":
            self.handle_upload()
            return

        self.send_json(HTTPStatus.NOT_FOUND, {"message": "API route not found"})

    def do_PUT(self):
        parsed = urllib.parse.urlparse(self.path)
        path = self.strip_base_path(parsed.path)
        if path is None:
            self.send_json(HTTPStatus.NOT_FOUND, {"message": "Not Found"})
            return

        match = re.match(r"^/api/playlists/([^/]+)$", path)
        if match:
            playlist_slug = urllib.parse.unquote(match.group(1))
            self.handle_update_playlist(playlist_slug)
            return

        self.send_json(HTTPStatus.NOT_FOUND, {"message": "API route not found"})

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        path = self.strip_base_path(parsed.path)
        if path is None:
            self.send_json(HTTPStatus.NOT_FOUND, {"message": "Not Found"})
            return

        playlist_match = re.match(r"^/api/playlists/([^/]+)$", path)
        if playlist_match:
            playlist_slug = urllib.parse.unquote(playlist_match.group(1))
            self.handle_delete_playlist(playlist_slug)
            return

        match = re.match(r"^/api/songs/(\d+)$", path)
        if match:
            query = urllib.parse.parse_qs(parsed.query)
            self.handle_delete_song(int(match.group(1)), query)
            return

        self.send_json(HTTPStatus.NOT_FOUND, {"message": "API route not found"})

    def handle_verify_upload_key(self) -> None:
        if not UPLOAD_LOCK_KEY:
            self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"message": "服务器未配置上传密钥"})
            return

        body = self.read_json_body()
        provided = str(body.get("key", "")).strip()
        if self.check_upload_key(provided):
            self.send_json(HTTPStatus.OK, {"ok": True})
            return
        self.send_json(HTTPStatus.UNAUTHORIZED, {"message": "上传密钥错误"})

    def handle_create_playlist(self) -> None:
        if not self.require_upload_key():
            return

        body = self.read_json_body()
        name = str(body.get("name", "")).strip()
        description = str(body.get("description", "")).strip()
        if not name:
            self.send_json(HTTPStatus.BAD_REQUEST, {"message": "歌单名称不能为空"})
            return

        with get_connection() as conn:
            max_order_row = conn.execute("SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM playlists").fetchone()
            next_order = int(max_order_row["max_order"]) + 1
            slug = ensure_unique_playlist_slug(conn, name)
            conn.execute(
                """
                INSERT INTO playlists (slug, name, description, sort_order)
                VALUES (?, ?, ?, ?)
                """,
                (slug, name, description, next_order),
            )
            conn.commit()

        self.send_json(
            HTTPStatus.CREATED,
            {
                "ok": True,
                "playlist_id": slug,
                "message": "歌单已创建",
            },
        )

    def handle_update_playlist(self, playlist_slug: str) -> None:
        if not self.require_upload_key():
            return

        body = self.read_json_body()
        name = str(body.get("name", "")).strip()
        description = str(body.get("description", "")).strip()
        if not name:
            self.send_json(HTTPStatus.BAD_REQUEST, {"message": "歌单名称不能为空"})
            return

        with get_connection() as conn:
            playlist = conn.execute(
                "SELECT id, slug FROM playlists WHERE slug = ?",
                (playlist_slug,),
            ).fetchone()
            if not playlist:
                self.send_json(HTTPStatus.NOT_FOUND, {"message": "歌单不存在"})
                return

            new_slug = playlist_slug
            if playlist_slug != "my-upload":
                new_slug = ensure_unique_playlist_slug(conn, name, exclude_id=playlist["id"])

            conn.execute(
                """
                UPDATE playlists
                SET slug = ?, name = ?, description = ?
                WHERE id = ?
                """,
                (new_slug, name, description, playlist["id"]),
            )
            conn.commit()

        self.send_json(
            HTTPStatus.OK,
            {
                "ok": True,
                "playlist_id": new_slug,
                "message": "歌单已更新",
            },
        )

    def ensure_my_upload_playlist(self, conn: sqlite3.Connection) -> int:
        row = conn.execute("SELECT id FROM playlists WHERE slug = 'my-upload'").fetchone()
        if row:
            return int(row["id"])

        max_order_row = conn.execute("SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM playlists").fetchone()
        next_order = int(max_order_row["max_order"]) + 1
        conn.execute(
            """
            INSERT INTO playlists (slug, name, description, sort_order)
            VALUES ('my-upload', '我的上传', '上传后的歌曲会保存在这里。', ?)
            """,
            (next_order,),
        )
        created = conn.execute("SELECT id FROM playlists WHERE slug = 'my-upload'").fetchone()
        return int(created["id"])

    def handle_delete_playlist(self, playlist_slug: str) -> None:
        if not self.require_upload_key():
            return

        if playlist_slug == "my-upload":
            self.send_json(HTTPStatus.BAD_REQUEST, {"message": "“我的上传”歌单不可删除"})
            return

        with get_connection() as conn:
            target = conn.execute(
                "SELECT id FROM playlists WHERE slug = ?",
                (playlist_slug,),
            ).fetchone()
            if not target:
                self.send_json(HTTPStatus.NOT_FOUND, {"message": "歌单不存在"})
                return

            my_upload_id = self.ensure_my_upload_playlist(conn)
            conn.execute(
                "UPDATE songs SET playlist_id = ? WHERE playlist_id = ?",
                (my_upload_id, target["id"]),
            )
            conn.execute("DELETE FROM playlists WHERE id = ?", (target["id"],))
            conn.commit()

        self.send_json(
            HTTPStatus.OK,
            {
                "ok": True,
                "message": "歌单已删除，原歌曲已转移到“我的上传”。",
            },
        )

    def handle_song_lyrics(self, song_id: int) -> None:
        with get_connection() as conn:
            song = conn.execute(
                "SELECT id, title, artist, album, lyrics, lyrics_status FROM songs WHERE id = ?",
                (song_id,),
            ).fetchone()
            if not song:
                self.send_json(HTTPStatus.NOT_FOUND, {"message": "歌曲不存在"})
                return

            cached = (song["lyrics"] or "").strip()
            if cached:
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "song_id": song_id,
                        "lyrics": cached,
                        "source": "cache",
                    },
                )
                return

            if (song["lyrics_status"] or "") == "missing":
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "song_id": song_id,
                        "lyrics": "",
                        "source": "none",
                    },
                )
                return

            lyrics = fetch_online_lyrics(song["title"], song["artist"], song["album"])
            if lyrics:
                conn.execute(
                    """
                    UPDATE songs
                    SET lyrics = ?, lyrics_status = 'found', lyrics_checked_at = ?
                    WHERE id = ?
                    """,
                    (lyrics, datetime.utcnow().isoformat(), song_id),
                )
                conn.commit()
            else:
                conn.execute(
                    """
                    UPDATE songs
                    SET lyrics_status = 'missing', lyrics_checked_at = ?
                    WHERE id = ?
                    """,
                    (datetime.utcnow().isoformat(), song_id),
                )
                conn.commit()

        self.send_json(
            HTTPStatus.OK,
            {
                "song_id": song_id,
                "lyrics": lyrics,
                "source": "online" if lyrics else "none",
            },
        )

    def handle_upload(self) -> None:
        if not self.require_upload_key():
            return

        content_type = self.headers.get("Content-Type", "")
        if "multipart/form-data" not in content_type:
            self.send_json(
                HTTPStatus.BAD_REQUEST,
                {"message": "Content-Type 必须是 multipart/form-data"},
            )
            return

        environ = {
            "REQUEST_METHOD": "POST",
            "CONTENT_TYPE": content_type,
            "CONTENT_LENGTH": self.headers.get("Content-Length", "0"),
        }
        form = cgi.FieldStorage(fp=self.rfile, headers=self.headers, environ=environ, keep_blank_values=True)

        file_items = form["files"] if "files" in form else None
        if file_items is None:
            self.send_json(HTTPStatus.BAD_REQUEST, {"message": "未接收到音频文件"})
            return

        if not isinstance(file_items, list):
            file_items = [file_items]

        playlist_slug = str(form.getvalue("playlist_slug", "my-upload")).strip() or "my-upload"
        artist = str(form.getvalue("artist", "")).strip()
        album = str(form.getvalue("album", "我的上传")).strip() or "我的上传"

        uploaded = 0
        with get_connection() as conn:
            playlist = conn.execute(
                "SELECT id, slug FROM playlists WHERE slug = ?",
                (playlist_slug,),
            ).fetchone()
            if not playlist:
                self.send_json(HTTPStatus.BAD_REQUEST, {"message": f"歌单不存在: {playlist_slug}"})
                return

            for item in file_items:
                original_name = getattr(item, "filename", None)
                if not original_name:
                    continue

                safe_name = sanitize_filename(original_name)
                suffix = Path(safe_name).suffix or ".mp3"
                stored_name = f"{datetime.utcnow().strftime('%Y%m%d%H%M%S')}_{uuid.uuid4().hex[:8]}{suffix}"
                target = SONGS_DIR / stored_name

                with target.open("wb") as fp:
                    fp.write(item.file.read())

                inferred_artist, inferred_title = infer_artist_and_title(original_name)
                final_artist = artist or inferred_artist or "本地上传"
                final_title = inferred_title or song_title_from_filename(original_name)
                matched_cover = fetch_online_cover(final_title, final_artist, album) or FALLBACK_COVER

                conn.execute(
                    """
                    INSERT INTO songs (
                        playlist_id, title, artist, album, cover, audio_url, lyrics, lyrics_status, lyrics_checked_at, source, created_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, '', 'pending', '', 'upload', ?)
                    """,
                    (
                        playlist["id"],
                        final_title,
                        final_artist,
                        album,
                        matched_cover,
                        f"/media/{stored_name}",
                        datetime.utcnow().isoformat(),
                    ),
                )
                uploaded += 1

            conn.commit()

        if uploaded == 0:
            self.send_json(HTTPStatus.BAD_REQUEST, {"message": "没有可用的音频文件"})
            return

        self.send_json(
            HTTPStatus.OK,
            {
                "message": f"上传成功，共 {uploaded} 首歌曲。",
                "count": uploaded,
                "playlist_id": playlist_slug,
            },
        )

    def handle_delete_song(self, song_id: int, query: dict) -> None:
        if not self.require_upload_key():
            return

        mode = str((query.get("mode") or ["entry"])[0]).strip().lower()
        if mode not in {"entry", "file"}:
            self.send_json(HTTPStatus.BAD_REQUEST, {"message": "mode 仅支持 entry 或 file"})
            return

        deleted_file = False
        with get_connection() as conn:
            song = conn.execute(
                "SELECT id, title, audio_url FROM songs WHERE id = ?",
                (song_id,),
            ).fetchone()
            if not song:
                self.send_json(HTTPStatus.NOT_FOUND, {"message": "歌曲不存在"})
                return

            audio_url = str(song["audio_url"] or "")
            if mode == "file" and audio_url.startswith("/media/"):
                target = SONGS_DIR / Path(audio_url).name
                if target.exists() and target.is_file():
                    target.unlink(missing_ok=True)
                    deleted_file = True

            conn.execute("DELETE FROM songs WHERE id = ?", (song_id,))
            conn.commit()

        if mode == "file":
            if deleted_file:
                message = "歌曲条目已删除，音频文件已删除。"
            else:
                message = "歌曲条目已删除，未找到本地音频文件。"
        else:
            message = "歌曲条目已删除（音频文件保留）。"

        self.send_json(
            HTTPStatus.OK,
            {
                "ok": True,
                "song_id": song_id,
                "mode": mode,
                "deleted_file": deleted_file,
                "message": message,
            },
        )

    def serve_media_file(self, path: str) -> None:
        filename = path.removeprefix("/media/")
        safe_name = Path(filename).name
        target = SONGS_DIR / safe_name

        if not target.is_file():
            self.send_json(HTTPStatus.NOT_FOUND, {"message": "文件不存在"})
            return

        content_type = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(target.stat().st_size))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()
        with target.open("rb") as fp:
            while True:
                chunk = fp.read(1024 * 64)
                if not chunk:
                    break
                self.wfile.write(chunk)


def run_server(port: int, base_path: str, songs_dir: str, upload_key: str) -> None:
    global BASE_PATH, SONGS_DIR, UPLOAD_LOCK_KEY
    BASE_PATH = normalize_base_path(base_path)
    SONGS_DIR = resolve_songs_dir(songs_dir)
    UPLOAD_LOCK_KEY = normalize_upload_key(upload_key)
    init_storage()
    server = ThreadingHTTPServer(("0.0.0.0", port), MusicRequestHandler)
    if BASE_PATH:
        print(f"Aurora Player server is running: http://127.0.0.1:{port}{BASE_PATH}/")
    else:
        print(f"Aurora Player server is running: http://127.0.0.1:{port}/")
    print(f"Songs directory: {SONGS_DIR}")
    if UPLOAD_LOCK_KEY:
        print("Upload lock: enabled")
    else:
        print("Upload lock: disabled (set --upload-key or UPLOAD_LOCK_KEY env)")
    server.serve_forever()


def main():
    parser = argparse.ArgumentParser(description="Aurora Player backend service")
    parser.add_argument("--port", type=int, default=8000, help="HTTP server port")
    parser.add_argument(
        "--base-path",
        type=str,
        default="",
        help="mount path prefix, e.g. /music",
    )
    parser.add_argument(
        "--songs-dir",
        type=str,
        default="songs",
        help="directory for uploaded audio files",
    )
    parser.add_argument(
        "--upload-key",
        type=str,
        default=os.environ.get("UPLOAD_LOCK_KEY", ""),
        help="upload/delete secret key (can also use UPLOAD_LOCK_KEY env)",
    )
    args = parser.parse_args()
    run_server(args.port, args.base_path, args.songs_dir, args.upload_key)


if __name__ == "__main__":
    main()
