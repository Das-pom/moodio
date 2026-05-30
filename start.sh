#!/usr/bin/env bash
# MooDio 服务守护脚本
# 用法: ./start.sh          启动所有服务（带自动重启守护）
#       ./start.sh stop     停止所有服务
#       ./start.sh status   查看服务状态
#       ./start.sh logs     查看日志

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
API_DIR="$SCRIPT_DIR/NeteaseCloudMusicApi"
MOODIO_DIR="$SCRIPT_DIR/moodio"
LOG_DIR="$SCRIPT_DIR/logs"
PID_DIR="$SCRIPT_DIR/.pids"

API_PORT=3000
VITE_PORT=5173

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
  lsof -i ":$1" -t 2>/dev/null | head -1
}

kill_service() {
  local port=$1
  local name=$2
  local pids
  pids=$(lsof -i ":$port" -t 2>/dev/null)
  if [ -n "$pids" ]; then
    echo "$pids" | xargs kill 2>/dev/null || true
    sleep 2
    pids=$(lsof -i ":$port" -t 2>/dev/null)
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
  NODE_OPTIONS="" node app.js >> "$LOG_DIR/api.log" 2>&1 &
  local api_pid=$!
  echo "$api_pid" > "$PID_DIR/api.pid"
  disown "$api_pid"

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
  NODE_OPTIONS="" npx vite --host >> "$LOG_DIR/vite.log" 2>&1 &
  local vite_pid=$!
  echo "$vite_pid" > "$PID_DIR/vite.pid"
  disown "$vite_pid"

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

# --- Watchdog: auto-restart both services if they die ---
watchdog() {
  log "🐶 守护进程已启动，监控 API + Vite..."
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Watchdog started" >> "$LOG_DIR/watchdog.log"

  while true; do
    # Check API
    if ! is_port_up "$API_PORT"; then
      warn "API 已停止响应，5秒后自动重启..."
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] API down, restarting..." >> "$LOG_DIR/watchdog.log"
      sleep 5
      cd "$API_DIR"
      NODE_OPTIONS="" node app.js >> "$LOG_DIR/api.log" 2>&1 &
      local api_pid=$!
      echo "$api_pid" > "$PID_DIR/api.pid"
      disown "$api_pid"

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

    # Check Vite
    if ! is_port_up "$VITE_PORT"; then
      warn "Vite 已停止响应，5秒后自动重启..."
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] Vite down, restarting..." >> "$LOG_DIR/watchdog.log"
      sleep 5
      cd "$MOODIO_DIR"
      NODE_OPTIONS="" npx vite --host >> "$LOG_DIR/vite.log" 2>&1 &
      local vite_pid=$!
      echo "$vite_pid" > "$PID_DIR/vite.pid"
      disown "$vite_pid"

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

case "${1:-start}" in
  start)
    log "🚀 启动 MooDio 全部服务..."
    start_api
    start_vite

    # Start watchdog in background
    watchdog &
    echo $! > "$PID_DIR/watchdog.pid"
    log "🐶 守护进程已启动，服务挂了会自动重启"

    echo ""
    log "========================================="
    log "  MooDio 已启动！"
    log "  前端: http://localhost:$VITE_PORT"
    log "  API:  http://localhost:$API_PORT"
    log "  日志: $LOG_DIR/"
    log "  守护: 运行中（自动重启）"
    log "========================================="
    echo ""
    log "运行 ./start.sh stop 来停止所有服务"

    # Keep script running so watchdog stays alive
    wait
    ;;

  stop)
    log "停止所有服务..."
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
    kill_service "$API_PORT" "API"
    rm -f "$PID_DIR"/*.pid
    log "所有服务已停止"
    ;;

  restart)
    $0 stop
    sleep 2
    $0 start
    ;;

  status)
    echo ""
    api_pid=$(get_pid_on_port "$API_PORT")
    vite_pid=$(get_pid_on_port "$VITE_PORT")
    wd_pid=""
    [ -f "$PID_DIR/watchdog.pid" ] && wd_pid=$(cat "$PID_DIR/watchdog.pid" 2>/dev/null)

    if [ -n "$api_pid" ]; then
      log "API:  运行中 (PID $api_pid, port $API_PORT)"
    else
      err "API:  未运行 (port $API_PORT)"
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
      vite)  tail -50 "$LOG_DIR/vite.log" ;;
      watch) tail -50 "$LOG_DIR/watchdog.log" ;;
      *)     tail -50 "$LOG_DIR/api.log" ;;
    esac
    ;;

  *)
    echo "用法: $0 {start|stop|restart|status|logs [api|vite|watch]}"
    exit 1
    ;;
esac
