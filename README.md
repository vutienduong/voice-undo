# Voice Undo

**Wait. Keep the rest.** A Twilio Voice AI Hackathon Track 1 MVP. The caller can interrupt, narrow a request, and cancel one item in a synthetic order. No order changes happen before explicit confirmation. A write only counts as successful once the receipt and order agree.

## Run locally without accounts or keys

Requires Node.js 24+. From the extracted project folder:

```sh
npm ci
npm start
```

Open **http://localhost:3000**. Select **Response lost after write**, click **Start rehearsal**, then **Run example**. The order panel should show only the medium green shirt cancelled. The browser console simulates Conversation Relay events; it is not an audio call.

For manual rehearsal, type “Cancel the whole order”, click **Interrupt agent**, type “Wait, just the green shirt”, then “Medium”. Say **Confirm green medium** only after you have read the full read-back. The exact phrase is intentional; “yes”, “yes, but…” and an interrupted read-back cannot commit.

```sh
npm run typecheck
npm test
npm run rehearse -- after
npm run rehearse -- before
npm run rehearse -- unverifiable
```

- **After:** the write committed but its response was lost; receipt + order read-back prove success.
- **Before:** no write committed; the agent refuses to claim success.
- **Unverifiable:** the simulator is configured so the write commits but read-back is unavailable; the agent does not claim success or attempt another write.

## Connect a real Twilio line

1. Run one Node instance on a host that supports long-lived WebSocket connections. Terminate TLS in front of it and give it a persistent volume for `DB_PATH`. The included Dockerfile binds port 3000 and expects HTTPS at the proxy. For a local test use a temporary HTTPS tunnel that supports WSS. Do not enable the browser rehearsal on a publicly reachable host unless you intend to expose it.
2. Copy `.env.example` to `.env` locally, or set equivalent secrets on the host. Set the bare external HTTPS `PUBLIC_BASE_URL`, `TWILIO_ACCOUNT_SID`, and `TWILIO_AUTH_TOKEN`. Keep the external paths exactly `/voice` and `/relay` so validation sees the same URL Twilio signs. Set a separate high-entropy `DEMO_VIEWER_KEY` (24+ characters) if you want the phone-call dashboard.
3. To use the AI intent classifier, set both `OPENAI_API_KEY` and `OPENAI_MODEL` to a model available to the account that supports strict Structured Outputs on the Responses API. Without those settings, or on recoverable model errors/timeouts, the app uses a fixture-only parser. Enable and verify the AI path for a hackathon entry, rather than relying on the parser. Do not put credentials in the repo, URLs, or the demo recording.
4. In Twilio, enable Conversation Relay for the account and configure a voice-capable number’s incoming call webhook to **POST** to `https://YOUR_HOST/voice`. Make a call. For the dashboard open `/demo` with **Watch a phone call**, enter the viewer key, and load the latest call. The phone fixture resets for each call. Set `PHONE_DEMO_FAULT=after` and restart the app if you want the live video to show the recovery path.
5. Before recording or sharing, verify an incoming call from the intended reviewer path on your configured account. Don’t rely on a trial number to accept unverified callers. Check actual account pricing and limits before upgrading or purchasing a number. Do not register or submit from this project until the owner approves.

## Implementation boundaries

```text
Phone → Twilio Conversation Relay → signed WebSocket → per-call controller
                                               └── intent classifier (no write tool)
                                                     controller → SQLite order + receipt
                                                     dashboard  ← fixture + event labels
```

- Twilio handles speech I/O. The controller ignores partial transcripts, drops stale intent results, invalidates interrupted read-backs and separates interpretation from authorization. Its read-backs use fixed text rather than free-form model output. “Undo” means discard an uncommitted draft, not reverse a verified cancellation.
- The order line and operation receipt update atomically. On an uncertain response, the controller reads back and never retries the write automatically. Whole-order requests can appear in dialogue but cannot write.
- Stores synthetic order data, call session IDs, and operational labels; no phone numbers, transcript or recordings are saved by the app. The optional classifier receives the current caller turn, so use only the example order and no personal details. Demo records age out after 24 hours; raw PSTN metrics and provider-side handling are outside this repo.
- The dashboard selects sessions using an optional key and exposes a fixture view only through a random, unlisted session ID. It is not a customer login or production order authorization mechanism. Three concurrent phone sessions, a rolling daily connected-call cap per process, and three-minute session timeouts are demo limits, not billing guarantees. For a public number, set Twilio-side spend safeguards as well.
- The time label in the trace is application processing, not end-to-end speech latency. Measure interruption and audio latency on a real call before claiming it.

## Verify before submitting

Local tests exercise the HTTP entry point, signed webhook/upgrade and received/sent WebSocket messages. The AI transport test uses a mock. Live Twilio/TTS and the real OpenAI model require provider credentials and have not been verified in this handoff.

For the recording: start with “Cancel the whole order… wait, just the green shirt,” let the agent clarify which size, then confirm. Show the order + receipt trace. Repeat five times on the phone before capturing the under-three-minute video. For submission see [Devpost requirements](https://twilio.devpost.com/), [Twilio Conversation Relay messages](https://www.twilio.com/docs/voice/conversationrelay/websocket-messages) and [Twilio trial restrictions](https://www.twilio.com/docs/usage/trials/try-out-voice).

## Demo and open source

[Watch the browser rehearsal (1:09)](https://youtu.be/vQ3G5ibsEoE), with simulated ConversationRelay events, ElevenLabs narration, and English captions. The app's order and receipt are verified locally. Live Twilio calls and judge dial-in are pending account activation, not demonstrated by this video.

This repository is distributed under the [MIT License](LICENSE) and contains a dependency lock and verification workflow. Keep `.env`, `data/` and `node_modules/` out of Git.
