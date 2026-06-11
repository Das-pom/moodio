# MooDio Agent

MooDio Agent is the local event process for alarm and wake-word flows. It runs on `127.0.0.1:8791` by default and pushes events to the frontend through Server-Sent Events.

## Start

From `前端`:

```bash
./start.sh start
```

Or run only the agent from `前端/moodio`:

```bash
npm run agent
```

## Alarm Store

Alarm state is stored locally at:

```text
前端/moodio/.moodio-agent/alarms.json
```

The default alarm is `morning`, disabled, at `08:00`.

## Product Control

When the frontend is connected to the agent, the chat input status strip shows:

```text
alarm 08:00 on
alarm 08:00 off
07:30
save alarm
test alarm
```

Click that pill to enable or disable the default `morning` alarm. When enabled, the agent scheduler emits `alarm_fired` at the configured time; the frontend then starts morning music and has MD greet you.

Change the time field to set the user alarm time. The frontend auto-saves valid `HH:mm` values through the agent; `save alarm` is kept as a manual fallback.

Click `test alarm` to immediately fire the same morning routine without waiting until the scheduled time. Use this after changing audio permissions, STT config, or external alarm integrations.

If the alarm is changed by the product UI, curl, Shortcut, or another local integration, the agent broadcasts `alarm_updated` over SSE so open frontend pages update their status strip immediately.

The page still needs to be open for browser playback and TTS. Browsers may block alarm playback until the page has received at least one user interaction, so click anywhere in MooDio once after opening it.

If an `alarm_fired` event happens while no frontend page is connected, the agent keeps that missed alarm briefly and replays it to the first frontend that connects. The default replay window is 120 seconds:

```env
MOODIO_AGENT_MISSED_ALARM_REPLAY_MS=120000
```

This is mainly for external alarm integrations that start services and open the page right after firing.

## API

Check status:

```bash
curl http://127.0.0.1:8791/health
```

List alarms:

```bash
curl http://127.0.0.1:8791/alarms
```

Set the morning alarm to every day at 08:00:

```bash
curl -X POST http://127.0.0.1:8791/alarms \
  -H 'Content-Type: application/json' \
  -d '{"id":"morning","enabled":true,"time":"08:00","routine":"morning","days":[0,1,2,3,4,5,6]}'
```

Enable or disable an alarm:

```bash
curl -X POST http://127.0.0.1:8791/alarms/morning/enable
curl -X POST http://127.0.0.1:8791/alarms/morning/disable
```

Fire an alarm immediately for testing:

```bash
curl -X POST http://127.0.0.1:8791/alarms/morning/fire
```

Manual external trigger, useful for macOS Shortcuts or other alarm systems:

```bash
curl -X POST http://127.0.0.1:8791/alarms/fire \
  -H 'Content-Type: application/json' \
  -d '{"source":"shortcut","routine":"morning","alarmId":"morning"}'
```

For a native alarm app or Shortcut, make the alarm action call this webhook after the alarm fires. That path bypasses the agent scheduler and immediately emits the same frontend `alarm_fired` event.

The repo also includes a helper script for external alarm systems:

```bash
前端/moodio/scripts/fire_morning_alarm.sh
```

The helper script now does three things:

```text
1. starts MooDio services through 前端/start.sh start
2. waits until the agent health endpoint is reachable
3. fires the morning alarm webhook
```

macOS Shortcuts can use "Run Shell Script" with:

```bash
/Users/das/code/MooDio/前端/moodio/scripts/fire_morning_alarm.sh
```

If the Shortcut should also bring the MooDio page to the front:

```bash
MOODIO_OPEN_APP=1 /Users/das/code/MooDio/前端/moodio/scripts/fire_morning_alarm.sh
```

With `MOODIO_OPEN_APP=1`, the script fires the alarm after the agent is ready and opens the frontend. If the page connects a moment after the webhook fires, the agent's missed-alarm replay window still delivers the event.

If the agent runs on a different port:

```bash
MOODIO_AGENT_BASE_URL=http://127.0.0.1:8791 /Users/das/code/MooDio/前端/moodio/scripts/fire_morning_alarm.sh
```

If another process already guarantees MooDio services are running:

```bash
MOODIO_START_SERVICES=0 /Users/das/code/MooDio/前端/moodio/scripts/fire_morning_alarm.sh
```

Fire the wake-word event manually for testing:

```bash
curl -X POST http://127.0.0.1:8791/wake-word/fire \
  -H 'Content-Type: application/json' \
  -d '{"source":"manual","transcript":"在么在么"}'
```

When the frontend receives `wake_word`, MD says "在呢，说。" and then starts continuous voice conversation mode. Browser microphone permission and speech-recognition support are still required for that final voice-input step.

There is also a page-level MVP listener in the chat input status strip: click `arm 在么在么`, then say `在么在么` while the page is open. That path emits the same frontend `wake_word` flow, but it is not a background/system hotword service.

## Day Values

`days` uses JavaScript weekday values:

```text
0 Sunday
1 Monday
2 Tuesday
3 Wednesday
4 Thursday
5 Friday
6 Saturday
```
