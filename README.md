# Switchboard 408

**One live Twilio phone call. Four distinct ElevenLabs v4 voices. Zero hangups.**

Built for the **Twilio Voice AI Hackathon — Track 2: The Voice-First NPC**.

At 2:14 AM, art authenticator Arthur Vance collapses in Room 408 of the Hotel Meridian and a $2.4M Vermeer vanishes from his briefcase. The bridge is flooded and the police are twenty minutes out. You dial the hotel night switchboard and work the fourth floor live — pressing phone keypad digits (`0`, `1`, `2`, `3`, `*`, `#`) or asking the night operator to patch you into four suspects on the **exact same call**.

Every time you switch rooms, **Switchboard 408** plays custom vintage switchboard audio (`play`), sends a live **Twilio Conversation Relay `config` update** to swap ElevenLabs v4 voices and Deepgram speech hints without dropping audio, reacts in real time when you interrupt a suspect mid-excuse, dynamically lowers a cornered suspect's ElevenLabs v4 voice stability so their voice gets shakier under pressure, and saves your investigation across calls in SQLite so the hotel world moves forward when you call back.

---

## Why It Uses Twilio Conversation Relay Deeply

| Twilio Capability | How Switchboard 408 Uses It |
| --- | --- |
| **Dynamic Mid-Call `config` Voice Switching** | Switches seamlessly between 4 distinct ElevenLabs v4 voices (`Marge`, `Viktor`, `Nadia`, `Officer Ray`) and room-specific Deepgram `hints` on one continuous WebSocket session. |
| **Dynamic Emotional Voice Stability** | When a suspect's Composure drops past key thresholds (`68%` → `35%`), pushes a live `config` update lowering ElevenLabs v4 stability (`0.50 → 0.34 → 0.22`) so their voice audibly cracks under interrogation. |
| **ElevenLabs v4 Inline Audio Tags** | Characters deliver natural `[sighs]`, `[whispering]`, `[gasp]`, `[clears throat]`, and `[chuckles]` reactions natively through Conversation Relay. |
| **Real Interruption Psychology (`interrupt`)** | Cancels the streaming LLM response via `AbortController`, records Twilio's `utteranceUntilInterrupt`, drops suspect composure (`-8`), and injects the exact cut-off phrase so suspects get flustered mid-excuse. |
| **Phone Keypad Control (`dtmfDetection="true"`)** | `0` Marge · `1` Viktor (Room 410) · `2` Nadia (Suite 412) · `3` Officer Ray (Security) · `*` Clue Recap · `#` Formal Accusation · `9` Fresh Case. |
| **Diegetic Phone SFX (`play`)** | Original studio sound effects (`patch-click.mp3`, `ring-short.mp3`, `intercom-buzz.mp3`, `case-solved.mp3`, `alarm-wrong.mp3`) streamed directly into the live call. |
| **Production Resilience** | `turnDetection="true"`, `applicationReconnect="true"`, `<Failover>` to Google Neural2/telephony, `events="config-updated"`, and `X-Twilio-Signature` validation on both `/voice` and `/ws`. |
| **Dual Judge Access (PSTN + WebRTC)** | Judges can dial the live Twilio US number **or** click **Call Live in Browser** via the **Twilio Voice JavaScript SDK**, while watching the Evidence Board and raw Conversation Relay JSON frames update in real time over SSE. |

---

## Architecture

```mermaid
flowchart LR
    Caller["Caller Phone (PSTN) or Browser (Twilio Voice JS SDK)"]
    Twilio["Twilio Programmable Voice + Conversation Relay\n(Deepgram Nova-3 STT · Turn Detection · ElevenLabs v4 TTS · Failover)"]
    Server["Switchboard 408 Server (Node.js 22 + Fastify + WS)"]
    LLM["Streaming LLM (Gemini 3.5 Flash / OpenRouter / OpenAI)"]
    DB[("SQLite Cross-Call Memory\n(Callers · Clues · Composure · Transcript · Telemetry)")]
    UI["Live Switchboard & Evidence Board UI (SSE + Voice JS SDK)"]

    Caller <-->|"Live Voice + DTMF Keypad"| Twilio
    Twilio -->|"POST /voice (X-Twilio-Signature)"| Server
    Server -->|"TwiML <Connect><ConversationRelay>"| Twilio
    Twilio <-->|"WSS /ws: setup, prompt, interrupt, dtmf, info ↔ text, config, play"| Server
    Server <-->|"Token Streaming + Tool Calls + AbortController"| LLM
    Server <--> DB
    Server -->|"SSE /api/events + /sfx/*.mp3"| UI
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the full WebSocket sequence diagram and state machine details.

---

## The Cast (4 Extensions, 1 Phone Number)

- **Ext 0 — Marge Callahan (Night Switchboard Operator):** Dry, sharp 30-year veteran running the board. Tracks your clues, patches lines, and records your formal accusation.
- **Ext 1 — Viktor Krol (Room 410, Art Dealer):** Smooth, defensive neighbor hiding an embarrassing 1:35 AM visit — and the crucial witness who saw who really walked into 408 at 1:45 AM.
- **Ext 2 — Nadia Laurent (Suite 412, VIP Concierge):** Poised, razor-sharp insider with a tidy chamomile-tea alibi that begins to fracture when you confront her with hard contradictions.
- **Ext 3 — Officer Ray Kowalski (Security Desk):** Gruff night guard holding the electronic door audit and the story of the suspicious 1:46 AM basement pipe call.

---

## Quick Start (Self-Host or Local Dev)

### Prerequisites
- Node.js 22+ (uses built-in `node:sqlite`)
- An upgraded Twilio account with the **Predictive and Generative AI/ML Features Addendum** enabled (Voice → Settings → Privacy & Security)
- An API key for Google Gemini (`gemini-3.5-flash`), OpenRouter, or OpenAI

### 1. Install & Configure
```bash
git clone https://github.com/osamaa/switchboard-408.git
cd switchboard-408
npm install
cp .env.example .env
# Fill in LLM_API_KEY, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER, PUBLIC_BASE_URL
```

### 2. Run Locally
```bash
npm start
# Open http://localhost:3000
```

### 3. Wire Your Twilio Number
1. Point your Twilio Phone Number's **Voice Webhook (`A call comes in`)** to `POST https://<your-domain>/voice`.
2. *(Optional — enables 1-click browser calling)* Create a TwiML App pointing to `POST https://<your-domain>/voice`, create a Twilio API Key + Secret, and set `TWILIO_API_KEY`, `TWILIO_API_SECRET`, and `TWILIO_TWIML_APP_SID` in `.env`.

### 4. Run the Automated End-to-End Verification Suite
```bash
npm test
```
Tests `/health`, `<ConversationRelay>` TwiML attributes + `<Failover>`, all 5 original SFX assets, simulated Conversation Relay WebSocket handshake, live DTMF mid-call `config` voice switching, streaming LLM clue extraction, real `interrupt` composure drop, formal accusation victory flow, and persistent cross-call memory.

---

## License

MIT — see [LICENSE](./LICENSE). All sound effects in `public/sfx/` are original assets created for this project.
