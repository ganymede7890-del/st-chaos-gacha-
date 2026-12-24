# Chaos Gacha for SillyTavern / TauriTavern

Roll random cards from the Chaos Gacha lists — the original work of [Bronzdeck](https://github.com/Bronzdeck/ChaosGacha) with the content, card effects and rebalance of the maintained [eternaldensity fork](https://github.com/eternaldensity/ChaosGacha) — directly inside SillyTavern or TauriTavern, and inject the results into your chat or the AI context.

Supported targets: **SillyTavern 1.19 – 1.20.1** and **TauriTavern 2.5.1 (Canary build, SillyTavern 1.19 base)**. The extension is an ES module and uses only `SillyTavern.getContext()` — it does not support older classic-script versions.

## Features

- **Local card lists** — all 5 categories bundled in `lists/` (Ability 1633, Familiar 666, Item 1217, Skill 390, Trait 763; 4669 entries), with names, rarities, fandom sources, thematic tags and full descriptions intact. Tree-only and deleted entries never roll.
- **12 ticket presets** — Trash, Bronze, Silver, Gold, Aluminium, Platinum, Diamond, Legendary, Mythical, Wild, Divine, Transcendent. Each ticket rolls inside its min/max rarity around its average exactly like the fork (Gold = 1.5/3.3/5.3, etc.); `wild` rolls uniform across the whole range.
- **Card-effect filters**:
  - **PG mode** (default on) — NSFW-tagged entries never roll.
  - **Hide Noncon** (default on, only relevant when PG mode is off).
  - **No Sci-Fi** — Tech-tagged entries never roll (for pre-modern worlds).
  - **Classic Familiars** — humanoid "character" familiars never roll.
- **Advantage tickets** — roll up to 10 wheels at once and keep the one you want (nothing is recorded until you pick; scripted rolls auto-keep the highest-rarity wheel).
- **Luck percentage** — every result shows the odds of that pull, plus its rarity class and source.
- **10 rarity classes** — Trash, Common, Uncommon, Rare, Elite, Epic, Legendary, Mythical, Divine, Transcendent — with the fork's colors.
- **Thematic tag and source filters** per roll (e.g. `tag=fire`, `source=Fate`).
- **`/gacha` slash command** (also reachable from the wand menu).
- **Roll button** in the extensions panel with preset, category, amount and advantage selectors; the drawer starts collapsed and remembers whether you left it open or closed.
- **Mobile-friendly result popup** with rarity-colored cards, tag pills and click-to-copy.
- **Roll history** — the last 100 rolls, viewable any time; re-inject or re-send old results.
- **`{{gacha_last}}` macro** — expands to the last rolled card, usable anywhere macros work.
- **Result injection** — after a roll, keep the cards in the AI context (extension prompt) or send them to the chat as a visible message, manually or automatically.
- **Multi-roll capped at 10 cards per roll** (fork ×10 parity), with no duplicate prizes per batch when the pool allows.

## Installation

### Extension installer (recommended)

1. SillyTavern → **Extensions** (magic wand icon) → **Install extension**.
2. Enter the Git URL: `https://github.com/ganymede7890-del/st-chaos-gacha-`
3. A **Chaos Gacha** panel appears in the extensions drawer.

### Manual

1. Download and unpack this repository.
2. Copy the `chaos-gacha` folder into `data/<user>/extensions/third-party/` (or `public/scripts/extensions/third-party/` on older layouts) of your SillyTavern / TauriTavern installation.
3. Reload the page.

## Usage

### Ticket presets

A "ticket" is the tier you roll with. It sets the minimum, average and maximum rarity of the result:

| Tier | Min | Avg | Max | Notes |
| --- | --- | --- | --- | --- |
| Trash | 0.1 | 0.5 | 1.5 | |
| Bronze | 0.1 | 1.3 | 3.3 | |
| Silver | 0.5 | 2.3 | 4.3 | |
| Gold | 1.5 | 3.3 | 5.3 | default |
| Aluminium | 1.0 | 4.0 | 6.0 | the joke tier |
| Platinum | 2.5 | 4.3 | 6.3 | |
| Diamond | 3.5 | 5.3 | 7.3 | |
| Legendary | 4.5 | 6.3 | 8.3 | |
| Mythical | 5.5 | 7.3 | 9.3 | |
| Wild | 1.0 | 5.0 | 10.0 | uniform odds across the whole range |
| Divine | 6.5 | 8.3 | 10.0 | |
| Transcendent | 7.5 | 9.3 | 10.0 | |

Like the original gacha, a roll can very rarely exceed a ticket's maximum by a small margin (the ±0.2 draw window) — if that happens, you got exceedingly lucky.

### Slash commands

| Command | Effect |
| --- | --- |
| `/gacha` | Roll 1 card from a random category (Gold preset) |
| `/gacha ability` | Roll 1 Ability |
| `/gacha item 3` | Roll 3 Items (max 10) |
| `/gacha divine` | Roll with the Divine ticket tier |
| `/gacha preset=diamond` | Named form of the above (any tier name) |
| `/gacha advantage=3` | Roll 3 wheels, keep 1 in the popup (silent=true auto-keeps the best) |
| `/gacha tag=fire` | Only roll entries with the fire tag (comma-separable) |
| `/gacha nottag=gun,vehicle` | Exclude entries with these tags |
| `/gacha source=Fate` | Only roll entries from a source |
| `/gacha pg=false` | Let NSFW entries roll this once (default: hidden) |
| `/gacha noncon=false scifi=true classic=true` | Per-roll filter overrides |
| `/gacha flat=true` | Uniform odds across the tier's range (wild-style) |
| `/gacha count=2 category=trait` | Named-argument form |
| `/gacha inject=prompt` | Roll and inject into the AI context |
| `/gacha inject=chat` | Roll and send to the chat |
| `/gacha silent=true` | Roll without the popup (for STscripts) |
| `/gacha tiers` | List the ticket presets |
| `/gacha history` | Open the roll history popup |
| `/gacha last` | Print the last rolled card |
| `/gacha send` | Send the last roll to the chat |
| `/gacha clear` | Clear history and remove the context injection |

The command returns the rolled cards as text, so it can be piped: `/echo {{pipe}}` after `/gacha`, etc.

### Macro

`{{gacha_last}}` expands to the most recently rolled card, e.g.:

```
[Chaos Gacha | Rare Ability | 3.5 | 4.12% odds | Generic] Fireball: Form and launch fireballs from your hands...
```

Use it in greetings, prompts, quick replies or wherever macros are substituted.

### Panel

The extensions drawer panel offers: ticket preset, category, amount and advantage selectors; the four card-effect filter toggles (PG mode, Hide Noncon, No Sci-Fi, Classic Familiars); a uniform-odds toggle; the **Roll** button; **History**; the after-roll behaviour (popup only / inject into AI context / send to chat); the context injection depth; a live count of rollable cards; and a link to remove the AI-context injection.

## Roll history

Rolls are stored per account in the extension settings (latest first, 100 entries kept). Each entry keeps the full cards, so you can re-inject or re-send old results from the history popup, or click any card to copy it in the fork's multi-line format (name, rarity, class, category, source, tags, odds, description).

## Credits

- **The original gacha lists** are the work of **Bronzdeck** ([Chaos Gacha repository](https://github.com/Bronzdeck/ChaosGacha)).
- **The bundled lists, ticket presets, tag taxonomy and card effects** come from **eternaldensity's maintained fork** ([eternaldensity/ChaosGacha](https://github.com/eternaldensity/ChaosGacha), data version `a80c5173b3`), which is 300+ commits of content and rebalance ahead of the original. The roll engine is a faithful port of the fork's `Gacha.py` / `web/js/gacha.js`.
- Extension code: ganymede7890-del, MIT license (see `LICENSE`).

## Changelog

### 2.0.0

- **Lists replaced with eternaldensity's fork** (4669 entries, sources, thematic tags, rebalanced rarities). Tree-only and deleted entries never roll.
- **Card effects implemented**: PG mode (hide NSFW), Hide Noncon, Sci-Fi filter (hide Tech), Classic Familiars — parsed before but never applied, now real filters with defaults matching the fork.
- **12 ticket presets** (Trash → Transcendent + Wild) replacing the old whole-pool rarity weighting; rolls now target each ticket's average inside its min/max range, ported from the fork's engine.
- **Advantage tickets** (up to ×10): interactive keep-one-of-N popup; scripted rolls auto-keep the best.
- **Source field + thematic tags + luck (odds) percentage** on results; 10 rarity classes with the fork's colors.
- `/gacha` named args: `preset=`, `advantage=`, `tag=`, `nottag=`, `source=`, `flat=`, `pg=`, `noncon=`, `scifi=`, `classic=`; new `tiers` action.
- Multi-roll cap raised to 10 (fork ×10 parity) with no duplicate prizes per batch; old settings migrate automatically.

### 1.1.0

- Roll history (last 100 rolls) with popup, per-entry re-inject / re-send, click-to-copy.
- `{{gacha_last}}` macro.
- Multi-roll capped at 5 cards per roll for balance.
- Rarity-weighted roll toggle, context depth setting.

### 1.0.0

- Initial release: 5 bundled categories, `/gacha` command, panel UI, result popup, AI-context / chat injection.
