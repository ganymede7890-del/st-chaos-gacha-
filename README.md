# Chaos Gacha for SillyTavern / TauriTavern

Roll random cards from [Bronzdeck's Chaos Gacha](https://github.com/Bronzdeck/ChaosGacha) lists directly inside SillyTavern or TauriTavern, and inject the results into your chat or the AI context.

Supported targets: **SillyTavern 1.19 – 1.20.1** and **TauriTavern 2.5.1 (Canary build, SillyTavern 1.19 base)**. The extension is an ES module and uses only `SillyTavern.getContext()` — it does not support older classic-script versions.

## Features

- **Local card lists** — all 5 categories bundled in `lists/` (Ability 1383, Familiar 460, Item 849, Skill 302, Trait 631; 3625 cards total), keeping names, rarities, tags (Nsfw / Character / Tech) and full descriptions intact.
- **`/gacha` slash command** (also reachable from the wand menu).
- **Roll button** in the extensions panel with category + amount selectors.
- **Mobile-friendly result popup** with rarity-colored cards (Common / Uncommon / Rare / Epic / Legendary).
- **Roll history** — the last 100 rolls, viewable any time; click a card to copy it.
- **`{{gacha_last}}` macro** — expands to the last rolled card, usable anywhere macros work.
- **Result injection** — after a roll, keep the cards in the AI context (extension prompt) or send them to the chat as a visible message, manually or automatically.
- **Multi-roll capped at 5 cards per roll** for balance.
- **Rarity-weighted rolls** (toggleable): card weight is `(11 − rarity)²`, so a 9.9-rarity card is roughly 100× rarer than a 0.1-rarity card within its pool. Legendary (rarity ≥ 8) pulls land around 1 in 250.

## Installation

### Extension installer (recommended)

1. SillyTavern → **Extensions** (magic wand icon) → **Install extension**.
2. Enter the Git URL: `https://github.com/ganymede7890-del/st-chaos-gacha`
3. A **Chaos Gacha** panel appears in the extensions drawer.

### Manual

1. Download and unpack this repository.
2. Copy the `chaos-gacha` folder into `data/<user>/extensions/third-party/` (or `public/scripts/extensions/third-party/` on older layouts) of your SillyTavern / TauriTavern installation.
3. Reload the page.

## Usage

### Slash commands

| Command | Effect |
| --- | --- |
| `/gacha` | Roll 1 card from a random category |
| `/gacha ability` | Roll 1 Ability |
| `/gacha item 3` | Roll 3 Items (max 5) |
| `/gacha count=2 category=trait` | Named-argument form |
| `/gacha inject=prompt` | Roll and inject into the AI context |
| `/gacha inject=chat` | Roll and send to the chat |
| `/gacha silent=true` | Roll without the popup (for STscripts) |
| `/gacha history` | Open the roll history popup |
| `/gacha last` | Print the last rolled card |
| `/gacha send` | Send the last roll to the chat |
| `/gacha clear` | Clear history and remove the context injection |

The command returns the rolled cards as text, so it can be piped: `/echo {{pipe}}` after `/gacha`, etc.

### Macro

`{{gacha_last}}` expands to the most recently rolled card, e.g.:

```
[Chaos Gacha | ability | Rarity 4.8 [Nsfw]] Hellflames: MHA - Allows you to emit and control powerful flames...
```

Use it in greetings, prompts, quick replies or wherever macros are substituted.

### Panel

The extensions drawer panel offers: category and amount selectors, the **Roll** button, **History**, the after-roll behaviour (popup only / inject into AI context / send to chat), the context injection depth, the rarity-weighting toggle and a link to remove the AI-context injection.

## Roll history

Rolls are stored per account in the extension settings (latest first, 100 entries kept). Each entry keeps the full cards, so you can re-inject or re-send old results from the history popup, or click any card to copy it.

## Credits

- **All gacha lists** are the work of **Bronzdeck**, from the [Chaos Gacha repository](https://github.com/Bronzdeck/ChaosGacha), release [v1.0.3](https://github.com/Bronzdeck/ChaosGacha/releases/tag/v1.0.3) (`Chaos.Gacha.zip`). They are bundled unmodified in `lists/` for local loading.
- Extension code: ganymede7890-del, MIT license (see `LICENSE`).

## Changelog

### 1.1.0

- Roll history (last 100 rolls) with popup, per-entry re-inject / re-send, click-to-copy.
- `{{gacha_last}}` macro.
- Multi-roll capped at 5 cards per roll for balance.
- Rarity-weighted roll toggle, context depth setting.

### 1.0.0

- Initial release: 5 bundled categories, `/gacha` command, panel UI, result popup, AI-context / chat injection.
