# Switchboard 408 — Architecture Deep-Dive

## 1. End-to-End Call Sequence

```mermaid
sequenceDiagram
    participant C as Caller (PSTN / Voice JS SDK)
    participant T as Twilio Conversation Relay
    participant S as Switchboard 408 (Fastify + WS)
    participant L as Streaming LLM (Gemini 3.5 Flash)
    participant U as Live Evidence Board UI (SSE)

    C->>T: Dials Twilio Number (or clicks Call Live in Browser)
    T->>S: POST /voice (X-Twilio-Signature verified)
    S-->>T: TwiML <Connect><ConversationRelay ttsProvider="ElevenLabs" turnDetection="true" dtmfDetection="true" applicationReconnect="true" events="config-updated"> + <Failover>
    T->>S: WSS /ws {"type":"setup", "from":"+1...", "callSid":"CA..."}
    S-->>U: SSE snapshot (Call #N loaded from SQLite)

    Note over C,S: Mid-Call Multi-Character Switch (Zero Hangup)
    C->>T: Presses keypad "3" (or says "Patch me to Security")
    T->>S: {"type":"dtmf","digit":"3"}
    S-->>T: {"type":"play","source":"https://.../sfx/patch-click.mp3"}
    S-->>T: {"type":"config","language":{"code":"en-US","ttsProvider":"ElevenLabs","voice":"UgBBYS2sOqTuMpoF3BR0-v4-0.46_0.80","hints":"..."}}
    S-->>T: {"type":"play","source":"https://.../sfx/intercom-buzz.mp3"}
    S-->>T: {"type":"text","token":"[sighs] Security desk, Ray speaking...","last":true}
    T-->>S: {"type":"info","name":"configUpdated",...}
    S-->>U: SSE snapshot + raw Twilio telemetry frame

    Note over C,S: Real-Time Streaming & Interruption Handling
    C->>T: Speaks question ("Check the Room 408 keycard logs")
    T->>S: {"type":"prompt","voicePrompt":"...","last":true}
    S->>L: Streaming Chat Completions + Tools (AbortController armed)
    L-->>S: Token stream (~650ms TTFB)
    S-->>T: {"type":"text","token":"...","last":false} (streamed live)
    C->>T: Interrupts suspect mid-sentence
    T->>S: {"type":"interrupt","utteranceUntilInterrupt":"...","durationUntilInterruptMs":540}
    S->>L: AbortController.abort()
    S->>S: Composure -8 in SQLite (if threshold crossed, sends live `config` stability drop)
    S-->>U: SSE composure gauge drop + INTERRUPTED transcript marker
```

## 2. Why Dynamic `config` Voice Switching Matters

Traditional multi-character phone experiences either force callers through clunky `<Redirect>` call legs (losing WebSocket context and introducing multi-second silence) or stick with a single voice. Switchboard 408 uses Twilio Conversation Relay's `config` WebSocket message to mutate the active `en-US` ElevenLabs v4 voice ID, stability parameter, and Deepgram speech recognition `hints` on the **exact same live WebSocket session** — keeping turn-taking latency low while seamlessly moving callers across four characters.

## 3. Dynamic Emotional Voice Stability

Each character defines three ElevenLabs v4 stability tiers:
- **Calm (`>= 68%` composure):** `0.46–0.50` stability (measured, controlled)
- **Rattled (`35–67%` composure):** `0.32–0.36` stability (edgier inflection)
- **Cracked (`< 35%` composure):** `0.22–0.28` stability (audibly shaken, maximum response to `[whispering]` / `[gasp]` audio tags)

To respect Twilio's `config` rate limits, stability updates are only emitted when a suspect crosses a tier boundary.

## 4. Persistence & Cross-Call World Progression

SQLite (`node:sqlite` in WAL mode) stores per-caller state keyed by normalized Caller ID (`+E164` for PSTN calls, `web:<identity>` for Voice JS SDK browser calls, `sim:<id>` for interactive simulator sessions):
- `call_count`: drives returning-caller greetings where the hotel story advances between calls.
- `clues_json`: pinned evidence cards with source extension and verbatim quote.
- `composure_json`: per-character composure scores preserved across room switches and callbacks.
- `gossip_json`: cross-room rumor feed so Nadia knows when you spooked Viktor on another line.
- `telemetry`: complete inbound/outbound Conversation Relay frame log streamed live to the dashboard.

## 5. Security & Anti-Fraud Controls

- **Webhook & WebSocket Authentication:** `X-Twilio-Signature` verified via `twilio.validateRequest` on `/voice`, `/voice/action`, and the `/ws` upgrade handshake when `VALIDATE_TWILIO_SIGNATURE=true`.
- **Outbound Call Guardrails:** Optional `/api/call-me` trigger is disabled by default, restricted strictly to US/Canada `+1` E.164 numbers, and rate-limited to 3 calls/hour/IP.
- **No Leaked Credentials:** `.env` is gitignored; `/api/config` and `/health` expose boolean readiness flags only.
