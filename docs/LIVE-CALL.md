# Voice Undo · Live call checklist

## 1. Prepare the demo host

The repo's optional Render Blueprint creates a single free Docker web service in Singapore, with a generated viewer key, a cap of 12 connected phone sessions per day, public rehearsal disabled, and automatic code deployments off. Import the private repo in Render's **New Blueprint** flow and review the plan/usage before applying. It creates no Twilio resources and sets no Twilio secrets.

Free hosting goes idle and its SQLite filesystem is ephemeral. That is fine for one synthetic call at a time, not durable storage. Before dialing, open the assigned HTTPS URL at `/health` and wait for HTTP 200. Do not depend on a free cold start for an unattended judging window. A paid always-on host is a separate decision.

## 2. Configure the phone line

In the host's Environment settings, save these together: `PUBLIC_BASE_URL` (the exact bare HTTPS origin), `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN`. Set `OPENAI_API_KEY` plus `OPENAI_MODEL` together if testing the real classifier. Use the host's secret fields, not Git, chat, or URLs. Redeploy and check `/health`: expect `telephonyConfigured: true`, `rehearsal: false` and `aiConfigured: true` when the classifier is enabled. The flags only mean the settings are present, not that the vendors accepted them.

In Twilio, complete Conversation Relay onboarding and use a dedicated **test number**, not an existing production line. Set the incoming Voice webhook to **POST** to `<origin>/voice`. The TwiML connects to `wss://<same-host>/relay`; no separate Twilio WebSocket setup is needed. TwiML explicitly selects ElevenLabs for text-to-speech using the Twilio default en-US voice. This setting uses Twilio ConversationRelay, not a direct ElevenLabs key; the live voice still requires a real test call. Use a caller allowed by the test account. A trial does not open the line to unverified judges.

## 3. Run the live acceptance

1. Warm the host. Dial the test number and listen for the synthetic-order greeting.
2. Say “Cancel the whole order.” While the agent is speaking, say “Wait, just the green shirt.” The old speech should stop. Answer “Medium”, let the agent finish its read-back, then say “Confirm green medium.”
3. In `/demo` choose **Watch a phone call**, enter the viewer key and load the latest call. Expect only Green/Medium to be cancelled, with **Interrupted → Confirmed → Verified** in the trace. Check that the other two remain active.
4. Repeat with `PHONE_DEMO_FAULT=after` to show a lost write response and successful verification. Repeat with `before` to show no change and no success claim. Reset the setting to `none` after rehearsal.
5. Repeat five normal live calls and record stop-on-interruption, incorrect item count and unverified-success count. The latter two must stay zero. Validate the real classifier separately; an apparently good call can still be using the fallback parser.

References: [Render Blueprint](https://render.com/docs/blueprint-spec) · [Free-host caveats](https://render.com/docs/free) · [Twilio Conversation Relay](https://www.twilio.com/docs/voice/conversationrelay) · [Twilio trial limits](https://www.twilio.com/docs/usage/trials/try-out-voice).
