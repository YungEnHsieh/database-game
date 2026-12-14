#!/usr/bin/env bash
# 一鍵安裝：確認／安裝 Node 24（透過 nvm），安裝套件，產生示範資料。
#   ./scripts/setup.sh           安裝完印出啟動方式
#   ./scripts/setup.sh --start   安裝完直接啟動（npm run dev）
# 可以重複執行；已經裝好的步驟會跳過。
set -euo pipefail

REQUIRED=24
NVM_VERSION=v0.40.3
cd "$(dirname "$0")/.."

say()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31m錯誤：%s\033[0m\n' "$*" >&2; exit 1; }

START=0
[[ "${1:-}" == "--start" ]] && START=1

case "$(uname -s)" in
  Linux|Darwin) ;;
  MINGW*|MSYS*|CYGWIN*)
    fail "Windows 請在 WSL（Ubuntu）裡執行這個腳本：安裝 WSL 後，在 WSL 終端機 git clone 這個 repo 再執行。" ;;
  *) fail "不支援的作業系統：$(uname -s)（需要 macOS、Linux 或 Windows 的 WSL）" ;;
esac

node_major() { command -v node >/dev/null 2>&1 && node -p 'process.versions.node.split(".")[0]' || echo 0; }

# ---- 1. Node 24 ---------------------------------------------------------
USED_NVM=0
if [[ "$(node_major)" -ge $REQUIRED ]]; then
  say "Node $(node -v) 已符合需求"
else
  [[ "$(node_major)" -gt 0 ]] && say "目前的 Node 是 $(node -v)，需要 $REQUIRED 以上，改用 nvm 安裝 Node $REQUIRED"
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [[ ! -s "$NVM_DIR/nvm.sh" ]]; then
    say "安裝 nvm $NVM_VERSION 到 $NVM_DIR"
    # nvm 的安裝程式會把載入 nvm 的幾行加進 shell 設定檔；macOS 預設的 zsh 可能還沒有 ~/.zshrc
    case "${SHELL:-}" in
      */zsh)  touch "$HOME/.zshrc" ;;
      */bash) if [[ "$(uname -s)" == Darwin ]]; then touch "$HOME/.bash_profile"; else touch "$HOME/.bashrc"; fi ;;
    esac
    url="https://raw.githubusercontent.com/nvm-sh/nvm/$NVM_VERSION/install.sh"
    if command -v curl >/dev/null 2>&1; then curl -fsSL "$url" | bash
    elif command -v wget >/dev/null 2>&1; then wget -qO- "$url" | bash
    else fail "需要 curl 或 wget 才能下載 nvm"; fi
  fi
  # shellcheck disable=SC1091
  # nvm.sh 在還沒裝任何 Node 時會回傳非 0，所以這一段暫時關掉 -e／-u
  set +eu
  . "$NVM_DIR/nvm.sh"
  say "用 nvm 安裝 Node $REQUIRED"
  nvm install $REQUIRED || fail "nvm install $REQUIRED 失敗"
  nvm use $REQUIRED >/dev/null
  nvm alias default $REQUIRED >/dev/null   # 之後新開的終端機預設就是 Node 24
  set -eu
  USED_NVM=1
  [[ "$(node_major)" -ge $REQUIRED ]] || fail "Node $REQUIRED 安裝失敗"
  say "已切換到 Node $(node -v)"
fi

# ---- 2. 套件 -----------------------------------------------------------
# node_modules 若是用舊版 Node 裝的，清掉重裝比較保險
if [[ -d node_modules && "$(cat node_modules/.node-major 2>/dev/null || echo none)" != "$(node_major)" ]]; then
  say "清除用其他 Node 版本裝的 node_modules"
  rm -rf node_modules packages/*/node_modules
fi
if [[ ! -d node_modules ]]; then
  say "安裝套件（npm ci）"
  npm ci
  node_major > node_modules/.node-major
else
  say "套件已安裝，略過"
fi

# ---- 3. 示範資料 -------------------------------------------------------
if [[ -f data/typewizard.sqlite ]]; then
  say "data/typewizard.sqlite 已存在，略過示範資料（要重做：npm run db:seed-demo -- --force）"
else
  say "產生示範資料（約 1 分鐘）"
  npm run db:seed-demo
fi

# ---- 完成 --------------------------------------------------------------
if [[ $START -eq 1 ]]; then
  say "啟動：伺服器 :8090 + 前端 http://localhost:5173（Ctrl+C 結束）"
  exec npm run dev
fi

say "安裝完成"
if [[ $USED_NVM -eq 1 ]]; then
  cat <<'EOF'

  Node 24 是用 nvm 裝的。這個終端機還是舊版 Node，請先執行下面這行（或開一個新的終端機）：

      source ~/.nvm/nvm.sh && nvm use 24

EOF
fi
cat <<'EOF'
  啟動：   npm run dev            然後開 http://localhost:5173
  報告 SQL：npm run report:sql
  也可以直接：./scripts/setup.sh --start
EOF
