# PokéRogue Duo

A lightweight, clean-room Android dual-screen wrapper for **live [PokéRogue](https://pokerogue.net/)** built for dual-screen Android handhelds (tested on **Retroid Pocket Duo**, Android 16).

- **Top Screen (`Display 0`):** Plays live `https://pokerogue.net/` directly in a fullscreen immersive WebView — real account login, cloud saves, daily runs, events, and automatic upstream updates (~2 MB APK).
- **Bottom Screen (`Display 2`):** Runs an edge-to-edge 4:3 AMOLED companion UI via Android's `DisplayManager` + `Presentation` (`FLAG_NOT_FOCUSABLE`, so tapping/scrolling the companion never steals physical gamepad focus from PokéRogue).

## Companion Features
- **⚔️ BATTLE:** Live enemy HP & boss shields, **enemy held items/berries** (flagging Reviver Seeds, Focus Bands, Sitrus, and stat berries), **trainer team roster bar**, **wild catch-value / starter upgrade alerts** (New Starter/Dex/Shiny/Form/Nature/HA + IV upgrades via IV Scanner or Full-Scout), `4× / 2× / ½× / ¼× / 0×` type effectiveness matrix, possible/revealed abilities, speed comparison, **per-ball catch-rate calculator**, move damage-range / KO previews, and a **tuned double-battle layout**.
- **🧠 PLAN (Fair Mode default + Full-Scout toggle):** Monte Carlo **Win% & survivors simulator** powered by PokéRogue's own simulated damage math, **Recommended Turn-1 plays** (attack vs. counter-swap / double-switch), **Counter-Swap & 0× Immunity Pivot advisor**, **Trainer AI switch predictor**, **6×N Team Matchup Grid**, and **Classic Boss Readiness** checks for Mega Rayquaza (W145/195) and Eternatus (W200).
- **🛒 SHOP:** Automatically highlights and switches when entering wave rewards; displays free rewards (tier-colored), paid shop items with affordability, **TM party compatibility** (`✓ Can Learn` / `Known`), usable party targets for consumables/evo items, Poké Ball bag counts, and party HP/held-item reference.
- **🗺️ BIOME:** Current biome & exit odds with **live missing-Pokémon badges** (`★ NEW` uncaught starter lines, `○ EVO` missing Dex evolutions, `✓ ALL CAUGHT` — synced live to your `dexData`), pure-DOM 35-biome **BFS shortest-path route planner**, and time-of-day wild/boss spawn pools with a **Missing Only** filter.
- **🎒 PARTY:** 6-slot team overview with HP, types, ability/passive, nature, Speed, stat stages, weaknesses, moves/PP, held items, run modifiers, and Classic boss readiness summary.

## Login Notes
- **Username / Password** and **Discord OAuth** work natively in the WebView (cookies and sessions persist across launches).
- When any text input is focused (Login, Register, search, nicknames), the bottom-screen companion automatically hides so the Retroid's bottom-screen Android keyboard appears unobstructed, then restores automatically once typing finishes.
- Google OAuth blocks embedded Android WebViews (`disallowed_useragent`); if your account uses Google sign-in, link a username/password or Discord login in a regular browser first.

## Building Locally
Requires JDK 21 and Android SDK (API 36).

```powershell
$env:JAVA_HOME = "$HOME\.jabba\jdk\temurin@21"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
.\gradlew.bat assembleDebug
```

Install to a connected Android device:
```powershell
& "$env:ANDROID_HOME\platform-tools\adb.exe" install -r app\build\outputs\apk\debug\app-debug.apk
```

## License
MIT License — see [LICENSE](LICENSE). Unofficial fan companion project, not affiliated with Pagefault Games, Nintendo, or The Pokémon Company.
