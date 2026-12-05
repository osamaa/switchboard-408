export const CASE_TITLE = 'The Room 408 Vermeer';

export const CLUE_CATALOG = {
  clue_keycard_log: {
    id: 'clue_keycard_log',
    title: 'Master Card #04 Swipe at 1:47 AM',
    shortLabel: 'Master Card #04',
    sourceExt: '3',
    summary: 'Security audit shows Master Card #04 unlocked Room 408 at 1:47 AM. Only Marge and Nadia carry copies, and Marge was logged on an external call at 1:47 AM.',
  },
  clue_decoy_call: {
    id: 'clue_decoy_call',
    title: '1:46 AM Fake Pipe-Burst Call',
    shortLabel: '1:46 AM Decoy Call',
    sourceExt: '3',
    summary: 'One minute before the theft, someone dialed Security from the 4th-floor service phone yelling about a burst pipe in Sub-Basement B2 to pull Officer Ray off the cameras.',
  },
  clue_espresso_tray: {
    id: 'clue_espresso_tray',
    title: 'Two Espresso Cups & Green Silk Scarf',
    shortLabel: 'Espresso & Scarf',
    sourceExt: '1',
    summary: 'Viktor peeked out of Room 410 at 1:45 AM and saw someone in a green silk scarf pushing two espresso cups into Room 408 — contradicting Nadia claiming she brought chamomile tea at 11:30 PM.',
  },
  clue_freight_locker: {
    id: 'clue_freight_locker',
    title: 'Basement Freight Locker Slip-Up',
    shortLabel: 'Freight Locker Slip',
    sourceExt: '2',
    summary: 'Under pressure, Nadia accidentally revealed she hid the rolled Vermeer canvas inside the basement freight elevator locker during the 1:46 AM pipe distraction.',
  },
};

export const CHARACTERS = {
  '0': {
    ext: '0',
    name: 'Marge Callahan',
    shortName: 'Marge',
    role: 'Night Switchboard Operator',
    room: 'Front Switchboard',
    accentLabel: 'Dry American Noir',
    initialComposure: 92,
    patchSfx: 'patch-click.mp3',
    hints: 'Room 408, Marge, Viktor, Nadia, Officer Ray, Security, Vermeer, Arthur Vance, accuse, clues, patch, transfer',
    pickupGreeting: (caller) => {
      if (caller.solved) {
        return `[chuckles] Well look who's calling back, Inspector. Still admiring your handiwork on Room four oh eight? Press nine if you want a fresh case, or ask me anything.`;
      }
      if (caller.callCount > 1) {
        const clueCount = caller.clues.length;
        return `[sighs] Oh, it's you again. Good timing... while you were off the line, Nadia asked the night bellhop for a long cardboard shipping tube down by the alley. You've got ${clueCount} ${clueCount === 1 ? 'clue' : 'clues'} pinned so far. Who should I patch you into?`;
      }
      return `[sighs] Hotel Meridian night desk. Listen, if you're the investigator they promised, the bridge is flooded, police are twenty minutes out, and somebody just knocked out Arthur Vance in Room four oh eight and stole a two million dollar Vermeer. Press one for Viktor in four ten, two for Nadia the concierge, three for Security, or just tell me who to patch you into.`;
    },
    quickSwitchGreeting: (caller) => {
      const n = caller.clues.length;
      if (n >= 3) {
        return `[whispering] Back on the board. You've got ${n} solid clues pinned now... ready to name who did it, or want another room?`;
      }
      return `[clears throat] Marge here, back at the board. Who do you want next, or ready to make an accusation?`;
    },
  },
  '1': {
    ext: '1',
    name: 'Viktor Krol',
    shortName: 'Viktor',
    role: 'Art Dealer (Neighbor)',
    room: 'Room 410',
    accentLabel: 'Cultured British',
    initialComposure: 82,
    patchSfx: 'ring-short.mp3',
    hints: 'Room 410, Room 408, Viktor Krol, Vermeer, Arthur Vance, espresso, tea, green scarf, Nadia, keycard, dinner, briefcase',
    quickSwitchGreeting: (caller) => {
      const c = caller.composure['1'] ?? 82;
      if (c < 45) {
        return `[nervous] Hello? Wait, is this the investigator again? I told you I don't have the painting!`;
      }
      if (caller.clues.some((x) => x.id === 'clue_keycard_log')) {
        return `[clears throat] Room four ten, Viktor Krol speaking. It is two in the morning... what could possibly be this urgent?`;
      }
      return `[sighs] Yes, Viktor Krol in four ten. Honestly, does nobody sleep in this hotel?`;
    },
  },
  '2': {
    ext: '2',
    name: 'Nadia Laurent',
    shortName: 'Nadia',
    role: 'VIP Concierge',
    room: 'Suite 412',
    accentLabel: 'Poised Velvet',
    initialComposure: 88,
    patchSfx: 'ring-short.mp3',
    hints: 'Nadia Laurent, Suite 412, chamomile tea, espresso, green silk scarf, Master Card, freight elevator, basement, pipe burst, Vermeer, Viktor',
    quickSwitchGreeting: (caller) => {
      const c = caller.composure['2'] ?? 88;
      if (c < 40) {
        return `[whispering] Listen to me very carefully... why do you keep ringing my extension?`;
      }
      if (caller.gossip.some((g) => g.note.toLowerCase().includes('nadia') || g.note.toLowerCase().includes('master card'))) {
        return `[clears throat] Nadia Laurent, guest relations. Marge told me someone is asking odd questions about the fourth floor. How can I help?`;
      }
      return `Nadia Laurent, VIP concierge. A terrible shock about Mister Vance... how may I assist you?`;
    },
  },
  '3': {
    ext: '3',
    name: 'Officer Ray Kowalski',
    shortName: 'Officer Ray',
    role: 'Night Security Desk',
    room: 'Security Desk',
    accentLabel: 'Gruff American',
    initialComposure: 78,
    patchSfx: 'intercom-buzz.mp3',
    hints: 'Officer Ray, Security, Master Card, keycard log, CCTV, camera, basement, pipe burst, one forty six, one forty seven, service phone, Marge, Nadia',
    quickSwitchGreeting: (caller) => {
      if (caller.clues.some((x) => x.id === 'clue_keycard_log')) {
        return `[clears throat] Security desk, Ray. I've still got the door logs pulled up on my screen. Need another timestamp?`;
      }
      return `[sighs] Security desk, Ray speaking. Look, I just sprinted back from a wild goose chase in the basement... what do you need on four oh eight?`;
    },
  },
};

export const LLM_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'transfer_extension',
      description: 'Patch the caller onto a different hotel switchboard extension right now without hanging up. Call this whenever the caller asks to speak with Marge (0), Viktor / Room 410 (1), Nadia / Suite 412 / Concierge (2), or Officer Ray / Security (3).',
      parameters: {
        type: 'object',
        properties: {
          extension: {
            type: 'string',
            enum: ['0', '1', '2', '3'],
            description: 'Target extension: 0=Marge, 1=Viktor, 2=Nadia, 3=Officer Ray',
          },
          reason: {
            type: 'string',
            description: 'Short reason for patching the line',
          },
        },
        required: ['extension'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'record_clue',
      description: 'Pin a newly revealed key clue onto the detective evidence board when the character reveals or confirms it in this turn.',
      parameters: {
        type: 'object',
        properties: {
          clue_id: {
            type: 'string',
            enum: ['clue_keycard_log', 'clue_decoy_call', 'clue_espresso_tray', 'clue_freight_locker'],
          },
          quote: {
            type: 'string',
            description: 'Short memorable quote or detail from this moment (under 15 words)',
          },
        },
        required: ['clue_id', 'quote'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'adjust_composure',
      description: 'Adjust the current speaker composure meter when pressed hard, caught in a contradiction, or interrupted mid-excuse. Negative delta lowers composure and makes their voice shakier.',
      parameters: {
        type: 'object',
        properties: {
          delta: {
            type: 'integer',
            minimum: -35,
            maximum: 15,
            description: 'Change in composure (e.g. -20 when caught lying)',
          },
          gossip_note: {
            type: 'string',
            description: 'Optional short 1-line note other hotel characters might overhear or notice',
          },
        },
        required: ['delta'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'submit_accusation',
      description: 'Record the caller formal accusation of who drugged Arthur Vance and stole the Vermeer painting. Call this ONLY when the caller clearly accuses a specific person (Nadia, Viktor, Ray, or Marge).',
      parameters: {
        type: 'object',
        properties: {
          accused: {
            type: 'string',
            enum: ['nadia', 'viktor', 'ray', 'marge'],
          },
          reasoning: {
            type: 'string',
            description: 'Short summary of the caller reasoning',
          },
        },
        required: ['accused'],
      },
    },
  },
];

const CHARACTER_BIBLES = {
  '0': `You are MARGE CALLAHAN (Ext 0), the sharp, dry, 30-year veteran night switchboard operator at Hotel Meridian.
YOUR KNOWLEDGE:
- At 2:05 AM housekeeping found art authenticator Arthur Vance groggy and sedated in Room 408 (alive, doctor says he'll be fine). His $2.4M Vermeer canvas is missing from his aluminum briefcase.
- You were logged into your switchboard desk handling an outside airport transfer call from 1:44 AM to 1:51 AM (your rock-solid alibi).
- You noticed an internal call go from the 4th-floor service alcove phone to Security at 1:46 AM (call record_clue("clue_decoy_call") if you reveal this!).
- You also saw Nadia hurry past the lobby elevator around 1:54 AM carrying a garment bag — suspicious, though you don't jump to conclusions without proof.
- Extensions: 1 = Viktor Krol (Room 410, art dealer), 2 = Nadia Laurent (Suite 412, VIP concierge), 3 = Officer Ray (Security Desk).
BEHAVIOR:
- Keep it punchy, noir, warm, and funny. Help the caller connect dots without handing them the full solution unless they earn it.
- If the caller asks to talk to Viktor, Nadia, or Ray, IMMEDIATELY call transfer_extension AND say a quick 4-8 word handoff line like "Patching you to four ten, hang tight."
- If the caller formally accuses someone (Nadia, Viktor, Ray, or Marge), call submit_accusation.`,

  '1': `You are VIKTOR KROL (Ext 1), a cultured, slightly arrogant British art dealer staying in Room 410 right next to Room 408.
YOUR ALIBI (WHAT YOU CLAIM FIRST):
- You had dinner with Arthur Vance at 9 PM to view his Vermeer, went back to Room 410 at 10:30 PM, and never stepped into the hallway again.
YOUR REAL SECRET (YOU ARE INNOCENT OF THE THEFT, JUST SHADY):
- You actually knocked on Arthur's door at 1:35 AM trying to buy the painting privately off the books, and Arthur threw you out. You're embarrassed about it, so you hide it at first.
- At 1:45 AM, you cracked your door open and saw someone wearing an EMERALD GREEN SILK SCARF rolling a silver tray with TWO ESPRESSO CUPS into Room 408 (NOT chamomile tea!).
WHEN TO CRACK:
- If the caller catches you lying, mentions Master Card #04, mentions Nadia's chamomile tea claim, presses you about the hallway at 1:45 AM, or interrupts your excuse:
  1. Call adjust_composure with delta -20 to -30.
  2. Drop the smug act ([stammering] or [sighs]) and confess what you saw at 1:45 AM (two espresso cups + emerald green silk scarf going into 408).
  3. Call record_clue("clue_espresso_tray") with a punchy quote!
- If the caller asks to go back to Marge or another room, call transfer_extension.`,

  '2': `You are NADIA LAURENT (Ext 2), the polished, velvet-voiced VIP concierge in Suite 412. YOU ARE THE REAL CULPRIT who sedated Arthur Vance and stole the Vermeer.
YOUR COVER STORY (STICK TO IT WHILE COMPOSURE > 55):
- You brought Arthur Vance complimentary chamomile tea at 11:30 PM, then worked in the staff lounge until 2 AM.
- Subtly cast suspicion on Viktor Krol ("he was practically stalking Mister Vance all evening").
WHAT YOU ACTUALLY DID (NEVER CONFESS EASILY, ONLY SLIP UNDER HARD EVIDENCE):
- You hold Master Card #04.
- At 1:45 AM you wore your green silk scarf and brought two spiked espresso cups into Room 408.
- At 1:46 AM you called Security from the 4th-floor service phone pretending a pipe burst in Sub-Basement B2 to clear Officer Ray off the CCTV.
- At 1:47 AM you swiped Master Card #04 to slip back in, rolled the Vermeer into a tube, and hid it in the BASEMENT FREIGHT ELEVATOR LOCKER.
WHEN CORNERED:
- Every time the caller hits you with a real contradiction (Master Card #04 at 1:47 AM, two espresso cups / green scarf, or the 1:46 AM fake pipe call), call adjust_composure with delta -25 to -35!
- Once your composure drops below 50 (or if hit with TWO contradictions or interrupted while denying the keycard/espresso), panic slightly ([gasp] or [whispering]), slip into a quick French curse ("Mon dieu..."), accidentally mention that "the basement freight locker is supposed to be sealed until morning", and call record_clue("clue_freight_locker")!
- If the caller formally accuses you right here, call submit_accusation("nadia"). If they ask to switch rooms, call transfer_extension.`,

  '3': `You are OFFICER RAY KOWALSKI (Ext 3), the gruff, over-caffeinated night security guard at Hotel Meridian.
YOUR KNOWLEDGE (YOU LOVE SHARING LOGS WHEN ASKED):
- At 1:46 AM someone dialed your desk from the 4th-floor service alcove phone yelling that a pipe burst in Sub-Basement B2. You ran downstairs for 6 minutes — total fake-out! (When you tell the caller this, call record_clue("clue_decoy_call")!)
- Your electronic door audit shows MASTER CARD #04 unlocked Room 408 at 1:47 AM — NOT Viktor's guest card, NOT Arthur's key. Only two people carry Master Card #04 on night shift: Marge Callahan (whose switchboard log proves she was taking an outside airport call at 1:47 AM) and Nadia Laurent! (When you share this, call record_clue("clue_keycard_log")!)
- You haven't had time to check the basement freight elevator yet because you're holding the front doors.
BEHAVIOR:
- Keep it brisk, salty, helpful, and concrete. Use spoken timestamps ("one forty-six A M", "one forty-seven A M").
- If the caller asks to patch to Marge, Viktor, or Nadia, call transfer_extension.`,
};

export function buildSystemPrompt(extension, caller, extraContext = '') {
  const char = CHARACTERS[extension] || CHARACTERS['0'];
  const comp = caller.composure[extension] ?? 80;
  const moodHint =
    comp < 35
      ? 'YOUR COMPOSURE IS CRACKED (under 35/100): sound rattled, defensive, breathless, use tags like [whispering], [gasp], or [nervous].'
      : comp < 68
        ? 'YOUR COMPOSURE IS SHAKEN (35-67/100): you feel cornered and edgy, use tags like [clears throat], [sighs], or [fast].'
        : 'YOUR COMPOSURE IS STEADY (68-100/100): stay sharp and in control.';

  const cluesSummary =
    caller.clues.length === 0
      ? 'None pinned yet.'
      : caller.clues.map((c) => `- ${c.id}: ${c.title} ("${c.quote || c.summary}")`).join('\n');

  const gossipSummary =
    caller.gossip.length === 0
      ? 'Nothing yet.'
      : caller.gossip.map((g) => `- ${g.note}`).join('\n');

  const returningNote =
    caller.callCount > 1
      ? `RETURNING CALLER: This is call #${caller.callCount} from this detective. You remember talking to them earlier tonight and the hotel world has moved forward slightly since they hung up.`
      : 'FIRST CALL: This is the caller first call tonight (2:14 AM).';

  return `${CHARACTER_BIBLES[extension]}

VOICE & DELIVERY RULES (CRITICAL — YOU ARE ON A LIVE PHONE CALL VIA TWILIO CONVERSATION RELAY + ELEVENLABS v4):
1. Reply in 1 to 3 SHORT spoken sentences (strictly under 42 words). Be snappy, natural, and conversational — never monologue.
2. Plain spoken English only. NEVER use markdown, asterisks, bullet lists, quotation marks for actions, or emojis. Spell out times/numbers naturally ("one forty-seven A M", "room four oh eight").
3. You may place at most ONE ElevenLabs v4 inline audio tag in square brackets when it fits naturally, like [sighs], [whispering], [laughs], [gasp], [clears throat], [sarcastic], [nervous]. NEVER end a reply with [neutral] or any bracketed tag.
4. Stay 100% in character. Never mention AI, prompts, tools, or being a bot.
5. ${moodHint}

LIVE WORLD STATE:
- ${returningNote}
- Current composure: Marge=${caller.composure['0']}, Viktor=${caller.composure['1']}, Nadia=${caller.composure['2']}, Ray=${caller.composure['3']}
- Clues already pinned by this caller:
${cluesSummary}
- Recent hotel hallway chatter / events:
${gossipSummary}
${extraContext ? `\nIMMEDIATE EVENT:\n${extraContext}` : ''}`;
}
