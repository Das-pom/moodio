#!/usr/bin/env bash
# MooDio 服务守护脚本
# 用法: ./start.sh          后台启动所有服务（带自动重启守护）
#       ./start.sh stop     停止所有服务
#       ./start.sh status   查看服务状态
#       ./start.sh logs     查看日志
#       ./start.sh install  安装 macOS LaunchAgent，登录后自动守护
#       ./start.sh uninstall 卸载 LaunchAgent

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$SCRIPT_DIR/NeteaseCloudMusicApi"
MOODIO_DIR="$SCRIPT_DIR/moodio"
SELF="$SCRIPT_DIR/start.sh"
LOG_DIR="$SCRIPT_DIR/logs"
PID_DIR="$SCRIPT_DIR/.pids"
LAUNCH_AGENT_LABEL="com.moodio.services"
LAUNCH_AGENT_PLIST="$HOME/Library/LaunchAgents/$LAUNCH_AGENT_LABEL.plist"

API_PORT=3000
GATEWAY_PORT=8787
GATEWAY_HOST=127.0.0.1
AGENT_PORT=8791
AGENT_HOST=127.0.0.1
VITE_PORT=5173
VITE_HOST=127.0.0.1

resolve_node_bin() {
  if [ -n "${NODE_BIN:-}" ] && [ -x "$NODE_BIN" ]; then
    echo "$NODE_BIN"
    return 0
  fi

  for candidate in \
    "$HOME/.nvm/versions/node/v22.22.3/bin/node" \
    "$HOME/.nvm/versions/node/default/bin/node" \
    /opt/homebrew/bin/node \
    /usr/local/bin/node \
    /usr/bin/node
  do
    if [ -x "$candidate" ]; then
      echo "$candidate"
      return 0
    fi
  done

  command -v node 2>/dev/null || echo node
}

NODE_BIN="$(resolve_node_bin)"
export PATH="$(dirname "$NODE_BIN"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

mkdir -p "$LOG_DIR" "$PID_DIR"

log() { echo -e "${GREEN}[MooDio]${NC} $1"; }
warn() { echo -e "${YELLOW}[MooDio]${NC} $1"; }
err() { echo -e "${RED}[MooDio]${NC} $1"; }

is_port_up() {
  local port=$1
  curl -s -o /dev/null "http://localhost:$port" 2>/dev/null
}

get_pid_on_port() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | head -1
}

kill_service() {
  local port=$1
  local name=$2
  local pids
  pids=$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null)
  if [ -n "$pids" ]; then
    echo "$pids" | xargs kill 2>/dev/null || true
    sleep 2
    pids=$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null)
    if [ -n "$pids" ]; then
      echo "$pids" | xargs kill -9 2>/dev/null || true
      sleep 1
    fi
    warn "$name 已停止 (port $port)"
  else
    warn "$name 未在运行 (port $port)"
  fi
}

start_api() {
  if is_port_up "$API_PORT"; then
    log "API 已在运行 (port $API_PORT)"
    return 0
  fi

  log "启动 NeteaseCloudMusicApi (port $API_PORT)..."
  cd "$API_DIR"
  nohup env NODE_OPTIONS="" "$NODE_BIN" app.js >> "$LOG_DIR/api.log" 2>&1 &
  local api_pid=$!
  echo "$api_pid" > "$PID_DIR/api.pid"

  # Wait for API to be ready
  local retries=0
  while [ $retries -lt 20 ]; do
    sleep 1
    if is_port_up "$API_PORT"; then
      log "API 启动成功 ✓ (port $API_PORT, PID $api_pid)"
      return 0
    fi
    retries=$((retries + 1))
  done

  err "API 启动超时，请检查 $LOG_DIR/api.log"
  return 1
}

start_vite() {
  if is_port_up "$VITE_PORT"; then
    log "Vite 已在运行 (port $VITE_PORT)"
    return 0
  fi

  log "启动 Vite 开发服务器 (port $VITE_PORT)..."
  cd "$MOODIO_DIR"
  nohup env NODE_OPTIONS="" "$NODE_BIN" "$MOODIO_DIR/node_modules/vite/bin/vite.js" --host "$VITE_HOST" --port "$VITE_PORT" >> "$LOG_DIR/vite.log" 2>&1 &
  local vite_pid=$!
  echo "$vite_pid" > "$PID_DIR/vite.pid"

  # Wait for Vite to be ready
  local retries=0
  while [ $retries -lt 15 ]; do
    sleep 1
    if is_port_up "$VITE_PORT"; then
      log "Vite 启动成功 ✓ (port $VITE_PORT, PID $vite_pid)"
      return 0
    fi
    retries=$((retries + 1))
  done

  err "Vite 启动超时，请检查 $LOG_DIR/vite.log"
  return 1
}

start_gateway() {
  if is_port_up "$GATEWAY_PORT"; then
    log "Gateway 已在运行 (port $GATEWAY_PORT)"
    return 0
  fi

  log "启动 MooDio Gateway (port $GATEWAY_PORT)..."
  cd "$MOODIO_DIR"
  nohup env NODE_OPTIONS="" MOODIO_GATEWAY_HOST="$GATEWAY_HOST" MOODIO_GATEWAY_PORT="$GATEWAY_PORT" "$NODE_BIN" "$MOODIO_DIR/server/gateway.mjs" >> "$LOG_DIR/gateway.log" 2>&1 &
  local gateway_pid=$!
  echo "$gateway_pid" > "$PID_DIR/gateway.pid"

  local retries=0
  while [ $retries -lt 15 ]; do
    sleep 1
    if is_port_up "$GATEWAY_PORT"; then
      log "Gateway 启动成功 ✓ (port $GATEWAY_PORT, PID $gateway_pid)"
      return 0
    fi
    retries=$((retries + 1))
  done

  err "Gateway 启动超时，请检查 $LOG_DIR/gateway.log"
  return 1
}

start_agent() {
  if is_port_up "$AGENT_PORT"; then
    log "Agent 已在运行 (port $AGENT_PORT)"
    return 0
  fi

  log "启动 MooDio Agent (port $AGENT_PORT)..."
  cd "$MOODIO_DIR"
  nohup env NODE_OPTIONS="" MOODIO_AGENT_HOST="$AGENT_HOST" MOODIO_AGENT_PORT="$AGENT_PORT" "$NODE_BIN" "$MOODIO_DIR/server/agent.mjs" >> "$LOG_DIR/agent.log" 2>&1 &
  local agent_pid=$!
  echo "$agent_pid" > "$PID_DIR/agent.pid"

  local retries=0
  while [ $retries -lt 15 ]; do
    sleep 1
    if is_port_up "$AGENT_PORT"; then
      log "Agent 启动成功 ✓ (port $AGENT_PORT, PID $agent_pid)"
      return 0
    fi
    retries=$((retries + 1))
  done

  err "Agent 启动超时，请检查 $LOG_DIR/agent.log"
  return 1
}

# --- Watchdog: auto-restart services if they die ---
watchdog() {
  echo "$$" > "$PID_DIR/watchdog.pid"
  trap 'rm -f "$PID_DIR/watchdog.pid"' EXIT

  log "🐶 守护进程已启动，监控 API + Gateway + Agent + Vite..."
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Watchdog started" >> "$LOG_DIR/watchdog.log"

  while true; do
    # Check API
    if ! is_port_up "$API_PORT"; then
      warn "API 已停止响应，5秒后自动重启..."
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] API down, restarting..." >> "$LOG_DIR/watchdog.log"
      sleep 5
      cd "$API_DIR"
      nohup env NODE_OPTIONS="" "$NODE_BIN" app.js >> "$LOG_DIR/api.log" 2>&1 &
      local api_pid=$!
      echo "$api_pid" > "$PID_DIR/api.pid"

      # Wait for restart
      local retries=0
      while [ $retries -lt 20 ]; do
        sleep 1
        if is_port_up "$API_PORT"; then
          log "API 自动重启成功 ✓ (PID $api_pid)"
          echo "[$(date '+%Y-%m-%d %H:%M:%S')] API restarted (PID $api_pid)" >> "$LOG_DIR/watchdog.log"
          break
        fi
        retries=$((retries + 1))
      done

      if [ $retries -eq 20 ]; then
        err "API 重启失败，下轮继续尝试..."
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] API restart failed" >> "$LOG_DIR/watchdog.log"
      fi
    fi

    # Check Gateway
    if ! is_port_up "$GATEWAY_PORT"; then
      warn "Gateway 已停止响应，5秒后自动重启..."
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] Gateway down, restarting..." >> "$LOG_DIR/watchdog.log"
      sleep 5
      cd "$MOODIO_DIR"
      nohup env NODE_OPTIONS="" MOODIO_GATEWAY_HOST="$GATEWAY_HOST" MOODIO_GATEWAY_PORT="$GATEWAY_PORT" "$NODE_BIN" "$MOODIO_DIR/server/gateway.mjs" >> "$LOG_DIR/gateway.log" 2>&1 &
      local gateway_pid=$!
      echo "$gateway_pid" > "$PID_DIR/gateway.pid"

      local retries=0
      while [ $retries -lt 15 ]; do
        sleep 1
        if is_port_up "$GATEWAY_PORT"; then
          log "Gateway 自动重启成功 ✓ (PID $gateway_pid)"
          echo "[$(date '+%Y-%m-%d %H:%M:%S')] Gateway restarted (PID $gateway_pid)" >> "$LOG_DIR/watchdog.log"
          break
        fi
        retries=$((retries + 1))
      done

      if [ $retries -eq 15 ]; then
        err "Gateway 重启失败，下轮继续尝试..."
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] Gateway restart failed" >> "$LOG_DIR/watchdog.log"
      fi
    fi

    # Check Agent
    if ! is_port_up "$AGENT_PORT"; then
      warn "Agent 已停止响应，5秒后自动重启..."
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] Agent down, restarting..." >> "$LOG_DIR/watchdog.log"
      sleep 5
      cd "$MOODIO_DIR"
      nohup env NODE_OPTIONS="" MOODIO_AGENT_HOST="$AGENT_HOST" MOODIO_AGENT_PORT="$AGENT_PORT" "$NODE_BIN" "$MOODIO_DIR/server/agent.mjs" >> "$LOG_DIR/agent.log" 2>&1 &
      local agent_pid=$!
      echo "$agent_pid" > "$PID_DIR/agent.pid"

      local retries=0
      while [ $retries -lt 15 ]; do
        sleep 1
        if is_port_up "$AGENT_PORT"; then
          log "Agent 自动重启成功 ✓ (PID $agent_pid)"
          echo "[$(date '+%Y-%m-%d %H:%M:%S')] Agent restarted (PID $agent_pid)" >> "$LOG_DIR/watchdog.log"
          break
        fi
        retries=$((retries + 1))
      done

      if [ $retries -eq 15 ]; then
        err "Agent 重启失败，下轮继续尝试..."
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] Agent restart failed" >> "$LOG_DIR/watchdog.log"
      fi
    fi

    # Check Vite
    if ! is_port_up "$VITE_PORT"; then
      warn "Vite 已停止响应，5秒后自动重启..."
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] Vite down, restarting..." >> "$LOG_DIR/watchdog.log"
      sleep 5
      cd "$MOODIO_DIR"
      nohup env NODE_OPTIONS="" "$NODE_BIN" "$MOODIO_DIR/node_modules/vite/bin/vite.js" --host "$VITE_HOST" --port "$VITE_PORT" >> "$LOG_DIR/vite.log" 2>&1 &
      local vite_pid=$!
      echo "$vite_pid" > "$PID_DIR/vite.pid"

      # Wait for restart
      local retries=0
      while [ $retries -lt 15 ]; do
        sleep 1
        if is_port_up "$VITE_PORT"; then
          log "Vite 自动重启成功 ✓ (PID $vite_pid)"
          echo "[$(date '+%Y-%m-%d %H:%M:%S')] Vite restarted (PID $vite_pid)" >> "$LOG_DIR/watchdog.log"
          break
        fi
        retries=$((retries + 1))
      done

      if [ $retries -eq 15 ]; then
        err "Vite 重启失败，下轮继续尝试..."
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] Vite restart failed" >> "$LOG_DIR/watchdog.log"
      fi
    fi

    sleep 10
  done
}

start_watchdog() {
  local wd_pid=""
  [ -f "$PID_DIR/watchdog.pid" ] && wd_pid=$(cat "$PID_DIR/watchdog.pid" 2>/dev/null || echo "")

  if [ -n "$wd_pid" ] && kill -0 "$wd_pid" 2>/dev/null; then
    log "守护进程已在运行 (PID $wd_pid)"
    return 0
  fi

  log "启动守护进程..."
  nohup "$SELF" watchdog-loop >> "$LOG_DIR/watchdog.log" 2>&1 &
  wd_pid=$!
  echo "$wd_pid" > "$PID_DIR/watchdog.pid"
  log "守护进程已启动 ✓ (PID $wd_pid)"
}

install_launch_agent() {
  mkdir -p "$HOME/Library/LaunchAgents"

  cat > "$LAUNCH_AGENT_PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LAUNCH_AGENT_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$SELF</string>
    <string>watchdog-loop</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$SCRIPT_DIR</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/launchd.out.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/launchd.err.log</string>
</dict>
</plist>
PLIST

  launchctl bootout "gui/$(id -u)" "$LAUNCH_AGENT_PLIST" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$LAUNCH_AGENT_PLIST"
  launchctl enable "gui/$(id -u)/$LAUNCH_AGENT_LABEL" 2>/dev/null || true
  launchctl kickstart -k "gui/$(id -u)/$LAUNCH_AGENT_LABEL"

  log "LaunchAgent 已安装并启动: $LAUNCH_AGENT_PLIST"
}

uninstall_launch_agent() {
  launchctl bootout "gui/$(id -u)" "$LAUNCH_AGENT_PLIST" 2>/dev/null || true
  rm -f "$LAUNCH_AGENT_PLIST"
  log "LaunchAgent 已卸载"
}

case "${1:-start}" in
  start)
    log "🚀 启动 MooDio 全部服务..."
    start_api
    start_gateway
    start_agent
    start_vite

    start_watchdog

    echo ""
    log "========================================="
    log "  MooDio 已启动！"
    log "  前端: http://$VITE_HOST:$VITE_PORT"
    log "  网关: http://$GATEWAY_HOST:$GATEWAY_PORT"
    log "  Agent: http://$AGENT_HOST:$AGENT_PORT"
    log "  API:  http://localhost:$API_PORT"
    log "  日志: $LOG_DIR/"
    log "  守护: 运行中（自动重启）"
    log "========================================="
    echo ""
    log "运行 ./start.sh stop 来停止所有服务"
    log "start 命令已退出后台，服务会继续运行"
    ;;

  watchdog-loop)
    watchdog
    ;;

  stop)
    log "停止所有服务..."
    if [ -f "$LAUNCH_AGENT_PLIST" ]; then
      launchctl bootout "gui/$(id -u)" "$LAUNCH_AGENT_PLIST" 2>/dev/null || true
    fi
    # Stop watchdog first
    if [ -f "$PID_DIR/watchdog.pid" ]; then
      wd_pid_stop=$(cat "$PID_DIR/watchdog.pid" 2>/dev/null || echo "")
      if [ -n "$wd_pid_stop" ]; then
        kill "$wd_pid_stop" 2>/dev/null || true
        log "守护进程已停止"
      fi
      rm -f "$PID_DIR/watchdog.pid"
    fi
    kill_service "$VITE_PORT" "Vite"
    kill_service "$AGENT_PORT" "Agent"
    kill_service "$GATEWAY_PORT" "Gateway"
    kill_service "$API_PORT" "API"
    rm -f "$PID_DIR"/*.pid
    log "所有服务已停止"
    ;;

  install)
    log "安装 MooDio LaunchAgent..."
    install_launch_agent
    ;;

  uninstall)
    log "卸载 MooDio LaunchAgent..."
    uninstall_launch_agent
    ;;

  restart)
    $0 stop
    sleep 2
    $0 start
    ;;

  status)
    echo ""
    api_pid=$(get_pid_on_port "$API_PORT")
    gateway_pid=$(get_pid_on_port "$GATEWAY_PORT")
    agent_pid=$(get_pid_on_port "$AGENT_PORT")
    vite_pid=$(get_pid_on_port "$VITE_PORT")
    wd_pid=""
    [ -f "$PID_DIR/watchdog.pid" ] && wd_pid=$(cat "$PID_DIR/watchdog.pid" 2>/dev/null)

    if [ -n "$api_pid" ]; then
      log "API:  运行中 (PID $api_pid, port $API_PORT)"
    else
      err "API:  未运行 (port $API_PORT)"
    fi

    if [ -n "$gateway_pid" ]; then
      log "Gateway: 运行中 (PID $gateway_pid, port $GATEWAY_PORT)"
    else
      err "Gateway: 未运行 (port $GATEWAY_PORT)"
    fi

    if [ -n "$agent_pid" ]; then
      log "Agent: 运行中 (PID $agent_pid, port $AGENT_PORT)"
    else
      err "Agent: 未运行 (port $AGENT_PORT)"
    fi

    if [ -n "$vite_pid" ]; then
      log "Vite: 运行中 (PID $vite_pid, port $VITE_PORT)"
    else
      err "Vite: 未运行 (port $VITE_PORT)"
    fi

    if [ -n "$wd_pid" ] && kill -0 "$wd_pid" 2>/dev/null; then
      log "守护: 运行中 (PID $wd_pid)"
    else
      warn "守护: 未运行"
    fi
    echo ""
    ;;

  logs)
    target="${2:-api}"
    case "$target" in
      api)   tail -50 "$LOG_DIR/api.log" ;;
      gateway) tail -50 "$LOG_DIR/gateway.log" ;;
      agent) tail -50 "$LOG_DIR/agent.log" ;;
      vite)  tail -50 "$LOG_DIR/vite.log" ;;
      watch) tail -50 "$LOG_DIR/watchdog.log" ;;
      *)     tail -50 "$LOG_DIR/api.log" ;;
    esac
    ;;

  *)
    echo "用法: $0 {start|stop|restart|status|logs [api|gateway|agent|vite|watch]|install|uninstall}"
    exit 1
    ;;
esac
