# voicechat

Minimal peer-to-peer voice rooms that run entirely in the browser and are hosted as a static site on GitHub Pages.

**Live:** https://110-105-107.github.io/voicechat/

## How it works

- **Full mesh.** Every person connects directly to every other person over WebRTC. Audio and chat never pass through a server.
- **No host machine.** Creating a room just picks a random code. The room exists as long as at least one person is in it, so the creator can leave and everyone else keeps talking. Anyone with the link can rejoin later.
- **Finding each other.** Browsers need a brief introduction before they can connect directly. That handshake goes through public [Nostr](https://nostr.com) relays via [Trystero](https://github.com/dmotz/trystero), encrypted with the room code (and the password, if set). Relays never see audio or messages.
- **Host role.** Whoever has been in the room longest is the host and can remove people. Every peer works this out from the same shared numbers, so no vote is needed. When the host leaves, the next longest-present person takes over automatically.

## Features

- Create a room or join by link or code, with an optional password
- Display names, speaking indicators, mute yourself (shortcut: `M`)
- Per-person volume (0–200%) and mute, for you only
- Mic sensitivity (noise gate) with a live level meter, and microphone selection
- Text chat. People who join late get the recent history from whoever is already there.
- Host can remove people
- Join without a microphone to listen and chat

## Limits

- A full mesh suits small groups; expect it to work well up to about 6–8 people.
- Some strict networks (corporate, some mobile carriers) block direct connections. Those people need a TURN relay. Add one to `TURN` at the top of `app.js` (free tiers exist, e.g. Metered Open Relay or ExpressTURN).
- Removing someone is enforced by everyone else's browser, not a server: the removed browser is blocked from the room, but a person could come back from a different browser or a private window. Use a password for rooms that matter.

## Run locally

Any static file server works:

```sh
python3 -m http.server 8642
```

Open http://localhost:8642. To simulate several people in one browser, add `?fresh` to the URL in each tab (it gives every tab its own throwaway identity).

## Deploy

Settings → Pages → Build and deployment → Source: **Deploy from a branch**, Branch: **main**, folder **/ (root)**. There is no build step.

## Files

| File | What it is |
| --- | --- |
| `index.html`, `style.css` | Markup and styles |
| `app.js` | Rooms, presence, host election, chat, UI |
| `audio.js` | Mic pipeline and per-person playback |
| `gate.js` | Noise gate, runs on the audio thread so it keeps working in background tabs |
| `vendor/trystero.js` | Trystero 0.27.0, single-file build (MIT) |
| `fonts/` | IBM Plex Sans 400/500, latin and latin-ext (SIL OFL 1.1, see `fonts/OFL.txt`) |
