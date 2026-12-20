# COUNTER 10V — CS2 ARENA

Multiplayer 3D browser FPS inspired by Counter-Strike 2 on Dust 2, built for 10–20 friend lobbies with **zero sign-in/account hassle** (just enter your mandatory nickname and play!).

## Features
- **Mandatory Nickname Entry (No Account / Email Required):** Type a 2–16 character nickname and jump straight into the match.
- **4 Game Modes:**
  1. **Bomb Defusal (CS2 / MR12):** Plant & Defuse C4 on **Bombsite A** or **Bombsite B**, 4.5s freeze time, 1:55 round timer, 40s C4 detonation countdown, dropped C4 recovery, halftime side-swap at 12 rounds, first to 13 wins, and 3rd-person Spectator Camera while eliminated.
  2. **Terror vs CT (TDM):** Team Deathmatch, first to 50 kills or 10:00.
  3. **All For Themselves (FFA):** Free-For-All PvP Deathmatch.
  4. **Practice With Bots:** Warmup with AI bots.
- **Voice Chat (Golosovoy Chat — Team + All/Enemies!):**
  - **Hold `V`:** Talk to **ALL** players in the match (including **enemies**!).
  - **Hold `T`:** Talk to **Your Team Only** (tactical team radio).
  - **`K`:** Cycle Push-To-Talk / Open Mic (All) / Open Mic (Team).
  - **`N`:** Mute / unmute incoming voice chat.

## Run Locally
```bash
npm install
npm start
```
Then open `http://localhost:3000`.

## Deploy on Render
1. Push this repository to GitHub.
2. Connect the repository as a **Web Service** on Render (`npm install` / `npm start`).
