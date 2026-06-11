# Voice Input

MooDio currently supports two voice-input modes.

The chat input area also shows a compact runtime strip:

- `agent`: SSE connection to the local agent.
- `arm 在么在么`: click once to arm page-level wake-word listening.
- `stt`: current voice-input mode.
- `voice idle/listening/transcribing`: the current input phase.

## Page-Level Wake Word

Click `arm 在么在么` in the chat input status strip. While the page remains open and the browser keeps microphone permission, MooDio listens for:

```text
在么在么
```

Common Chinese recognition variants such as `在吗在吗` and `在不在` are also accepted.

When matched, the frontend emits the same local `wake_word` flow used by the agent webhook: MD says `在呢，说。`, then starts continuous voice conversation mode.

In continuous voice conversation mode, each recognized utterance is submitted to MD. After MD replies and TTS finishes, MooDio reopens listening automatically until the user clicks the microphone button again.

This is an MVP wake listener, not a system-level always-on hotword engine. It depends on browser `SpeechRecognition` / `webkitSpeechRecognition`, page focus/lifetime, and microphone permission. For background or lock-screen wake-up, use the local agent plus a native wake-word process later.

If the browser does not expose Web Speech, MooDio falls back to short `MediaRecorder` chunks and `/stt/transcribe`. That fallback requires a configured gateway STT provider.

## Web Speech Mode

This is the default:

```env
VITE_MOODIO_VOICE_INPUT_MODE=web-speech
```

It uses browser `SpeechRecognition` / `webkitSpeechRecognition`. It is quick, but depends on browser support and microphone permission.

## Gateway STT Mode

Set:

```env
VITE_MOODIO_VOICE_INPUT_MODE=gateway-stt
```

In this mode the frontend records a short audio clip with `MediaRecorder`, posts it to:

```text
POST /stt/transcribe
```

The gateway response shape is:

```json
{ "text": "..." }
```

If no provider is configured, the gateway returns `503`.

## Mock Provider

For local pipeline testing:

```env
MOODIO_STT_PROVIDER=mock
VITE_MOODIO_VOICE_INPUT_MODE=gateway-stt
```

Then check:

```bash
curl http://127.0.0.1:8787/stt/health
```

And test the endpoint:

```bash
curl -X POST http://127.0.0.1:8787/stt/transcribe \
  -H 'Content-Type: application/json' \
  -d '{"audioBase64":"AAAA","mimeType":"audio/webm","mockTranscript":"播放一首早晨听的歌"}'
```

Real STT provider integration should be added behind the same `/stt/transcribe` contract so the frontend does not need another rewrite.

## OpenAI Provider

Set:

```env
MOODIO_STT_PROVIDER=openai
OPENAI_API_KEY=sk-...
OPENAI_STT_MODEL=gpt-4o-mini-transcribe
VITE_MOODIO_VOICE_INPUT_MODE=gateway-stt
```

Optional:

```env
OPENAI_API_BASE_URL=https://api.openai.com/v1
```

The gateway posts the recorded audio to:

```text
POST /v1/audio/transcriptions
```

The frontend contract stays unchanged:

```json
{ "text": "..." }
```
