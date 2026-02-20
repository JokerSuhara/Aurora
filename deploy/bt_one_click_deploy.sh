#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "Please run as root: sudo bash deploy/bt_one_click_deploy.sh"
  exit 1
fi

APP_NAME="${APP_NAME:-aurora-music}"
DOMAIN="${DOMAIN:-joker233.top}"
BASE_PATH="${BASE_PATH:-/music}"
PORT="${PORT:-8001}"
RUN_USER="${RUN_USER:-www}"
RUN_GROUP="${RUN_GROUP:-www}"
APP_DIR="${APP_DIR:-/www/wwwroot/${DOMAIN}/_music_app}"
PYTHON_BIN="${PYTHON_BIN:-python3}"
WRITE_NGINX="${WRITE_NGINX:-0}"
NGINX_CONF="${NGINX_CONF:-/www/server/panel/vhost/nginx/${DOMAIN}.conf}"
UPLOAD_LOCK_KEY="${UPLOAD_LOCK_KEY:-change_me_to_private_key}"

BASE_PATH="/${BASE_PATH#/}"
if [[ "${BASE_PATH}" != "/" ]]; then
  BASE_PATH="${BASE_PATH%/}"
fi
if [[ "${BASE_PATH}" == "/" ]]; then
  BASE_PATH=""
fi

if [[ -z "${BASE_PATH}" ]]; then
  echo "BASE_PATH cannot be empty for this deployment script. Example: /music"
  exit 1
fi

if [[ ! -d "${APP_DIR}" ]]; then
  echo "APP_DIR not found: ${APP_DIR}"
  echo "Create it and upload project files first."
  exit 1
fi

if [[ ! -f "${APP_DIR}/server.py" ]]; then
  echo "server.py not found in ${APP_DIR}"
  echo "Upload project files first."
  exit 1
fi

if ! command -v "${PYTHON_BIN}" >/dev/null 2>&1; then
  echo "Python not found: ${PYTHON_BIN}"
  exit 1
fi

if [[ "${UPLOAD_LOCK_KEY}" == "change_me_to_private_key" ]]; then
  echo "Warning: using default UPLOAD_LOCK_KEY. Set a strong private key in env before deployment."
fi

echo "[1/7] Preparing directories..."
mkdir -p "${APP_DIR}/songs" "${APP_DIR}/data"
chown -R "${RUN_USER}:${RUN_GROUP}" "${APP_DIR}/songs" "${APP_DIR}/data" || true

echo "[2/7] Preparing virtualenv..."
if [[ ! -d "${APP_DIR}/.venv" ]]; then
  "${PYTHON_BIN}" -m venv "${APP_DIR}/.venv"
fi

if [[ ! -x "${APP_DIR}/.venv/bin/python" ]]; then
  echo "Virtualenv python not found: ${APP_DIR}/.venv/bin/python"
  echo "Please install python3-venv and recreate .venv."
  exit 1
fi

if ! "${APP_DIR}/.venv/bin/python" -m pip --version >/dev/null 2>&1; then
  "${APP_DIR}/.venv/bin/python" -m ensurepip --upgrade >/dev/null 2>&1 || true
fi

if ! "${APP_DIR}/.venv/bin/python" -m pip --version >/dev/null 2>&1; then
  echo "pip is unavailable inside virtualenv."
  echo "Install system packages then retry:"
  echo "  apt-get update && apt-get install -y python3-venv python3-pip"
  exit 1
fi

"${APP_DIR}/.venv/bin/python" -m pip install --upgrade pip >/dev/null
"${APP_DIR}/.venv/bin/python" -m pip install requests >/dev/null

echo "[3/7] Writing systemd service..."
SERVICE_FILE="/etc/systemd/system/${APP_NAME}.service"
UPLOAD_LOCK_KEY_ESCAPED="${UPLOAD_LOCK_KEY//\\/\\\\}"
UPLOAD_LOCK_KEY_ESCAPED="${UPLOAD_LOCK_KEY_ESCAPED//\"/\\\"}"
cat > "${SERVICE_FILE}" <<EOF
[Unit]
Description=Aurora Player Backend
After=network.target

[Service]
Type=simple
User=${RUN_USER}
Group=${RUN_GROUP}
WorkingDirectory=${APP_DIR}
ExecStart=${APP_DIR}/.venv/bin/python ${APP_DIR}/server.py --port ${PORT} --base-path ${BASE_PATH} --songs-dir ${APP_DIR}/songs
Restart=always
RestartSec=3
Environment=PYTHONUNBUFFERED=1
Environment=UPLOAD_LOCK_KEY="${UPLOAD_LOCK_KEY_ESCAPED}"
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

echo "[4/7] Starting service..."
systemctl daemon-reload
systemctl enable --now "${APP_NAME}"
sleep 1
systemctl --no-pager --full status "${APP_NAME}" | sed -n '1,18p'

NGINX_BLOCK=$(cat <<EOF
# >>> aurora-music start >>>
location = ${BASE_PATH} {
    return 301 ${BASE_PATH}/;
}

location ^~ ${BASE_PATH}/ {
    proxy_pass http://127.0.0.1:${PORT};
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Real-IP \$remote_addr;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto \$scheme;
    client_max_body_size 200m;
}
# <<< aurora-music end <<<
EOF
)

if [[ "${WRITE_NGINX}" == "1" ]]; then
  echo "[5/7] Updating nginx conf automatically..."
  if [[ ! -f "${NGINX_CONF}" ]]; then
    echo "Nginx conf not found: ${NGINX_CONF}"
    echo "Set NGINX_CONF=/path/to/your.conf"
    exit 1
  fi

  cp "${NGINX_CONF}" "${NGINX_CONF}.bak.$(date +%Y%m%d%H%M%S)"
  export NGINX_CONF BASE_PATH PORT
  "${APP_DIR}/.venv/bin/python" - <<'PY'
import os
from pathlib import Path

conf_path = Path(os.environ["NGINX_CONF"])
base_path = os.environ["BASE_PATH"]
port = os.environ["PORT"]
start = "# >>> aurora-music start >>>"
end = "# <<< aurora-music end <<<"
block = f"""{start}
location = {base_path} {{
    return 301 {base_path}/;
}}

location ^~ {base_path}/ {{
    proxy_pass http://127.0.0.1:{port};
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 200m;
}}
{end}
"""

text = conf_path.read_text(encoding="utf-8")
if start in text and end in text:
    s = text.index(start)
    e = text.index(end) + len(end)
    updated = text[:s] + block + text[e:]
else:
    idx = text.rfind("}")
    if idx == -1:
        raise SystemExit("Invalid nginx conf: no closing brace found")
    updated = text[:idx].rstrip() + "\n\n" + block + "\n}\n"
conf_path.write_text(updated, encoding="utf-8")
PY

  echo "[6/7] Testing and reloading nginx..."
  nginx -t
  systemctl reload nginx
else
  echo "[5/7] Skipped nginx auto-write (WRITE_NGINX=0)."
  echo "Add this block into your site nginx config manually:"
  echo
  echo "${NGINX_BLOCK}"
  echo
  echo "[6/7] After manual edit, run: nginx -t && systemctl reload nginx"
fi

echo "[7/7] Done."
echo "Visit: http://${DOMAIN}${BASE_PATH}/"
echo "Service logs: journalctl -u ${APP_NAME} -f"
