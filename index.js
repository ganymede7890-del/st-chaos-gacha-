/**
 * Chaos Gacha — a SillyTavern / TauriTavern extension
 *
 * Roll cards from the Chaos Gacha lists by Bronzdeck, with the card effects
 * and rebalance of eternaldensity's maintained fork:
 *   original lists: https://github.com/Bronzdeck/ChaosGacha
 *   fork (data + mechanics): https://github.com/eternaldensity/ChaosGacha
 *
 * Targets: SillyTavern 1.19 – 1.20.1 and TauriTavern 2.5.1 (Canary, ST 1.19 base).
 * ES module + SillyTavern.getContext() only. No classic-script compatibility.
 *
 * Features:
 *  - /gacha slash command (also reachable from the wand menu)
 *  - Roll button in the extensions panel + mobile-friendly result popup
 *  - 12 ticket presets (Trash → Transcendent, plus Wild) with the fork's
 *    min/avg/max rarity parameters and average-targeted rolls
 *  - Card effects: PG mode (hides NSFW entries), Noncon filter, Sci-Fi
 *    filter (hides Tech entries), Classic Familiars (hides humanoid
 *    "character" familiars), Tree entries never roll
 *  - Advantage tickets: roll up to 10 wheels and keep the one you want
 *  - Source field, thematic tags and luck (odds) percentage on results
 *  - 10 rarity classes (Trash → Transcendent) with the fork's colors
 *  - Roll history (persisted, last 100 rolls)
 *  - {{gacha_last}} macro
 *  - Inject the rolled card into the AI context (extension prompt) or the chat
 *  - Multi-roll capped at 10 cards per roll (fork ×10 parity)
 *
 * The gacha lists are the work of Bronzdeck and eternaldensity and are
 * bundled locally in ./lists/.
 */
'use strict';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const EXTENSION_NAME = 'chaos-gacha';
const EXT_PROMPT_KEY = 'chaos_gacha_last';
const SETTINGS_KEY = 'chaosGacha';
const HISTORY_MAX = 100;
const MAX_ROLLS_PER_ROLL = 10; // balance cap: at most 10 cards per roll (fork ×10)
const MAX_ADVANTAGE = 10;      // up to Decuple Advantage
const LISTS_VERSION = 'eternaldensity fork, data a80c5173b3';
const LISTS_URL = 'https://github.com/eternaldensity/ChaosGacha';
const LISTS_URL_ORIG = 'https://github.com/Bronzdeck/ChaosGacha';

const CATEGORIES = [
    { id: 'ability', label: 'Ability' },
    { id: 'familiar', label: 'Familiar' },
    { id: 'item', label: 'Item' },
    { id: 'skill', label: 'Skill' },
    { id: 'trait', label: 'Trait' },
];
const CATEGORY_IDS = CATEGORIES.map(c => c.id);

// Ticket presets, ported 1:1 from the fork's web data (web/data/entries.js).
// A ticket rolls inside [min, max] around avg; 'wild' flattens the rarity
// weighting to uniform inside its range.
const TIERS = [
    { name: 'trash',        label: 'Trash',        min: 0.1, avg: 0.5, max: 1.5,  color: '#708090' },
    { name: 'bronze',       label: 'Bronze',       min: 0.1, avg: 1.3, max: 3.3,  color: '#74573e' },
    { name: 'silver',       label: 'Silver',       min: 0.5, avg: 2.3, max: 4.3,  color: '#acb9b8' },
    { name: 'gold',         label: 'Gold',         min: 1.5, avg: 3.3, max: 5.3,  color: '#f6c54c' },
    { name: 'aluminium',    label: 'Aluminium',    min: 1.0, avg: 4.0, max: 6.0,  color: '#ede6d6' },
    { name: 'platinum',     label: 'Platinum',     min: 2.5, avg: 4.3, max: 6.3,  color: '#bcd5eb' },
    { name: 'diamond',      label: 'Diamond',      min: 3.5, avg: 5.3, max: 7.3,  color: '#9bf3eb' },
    { name: 'legendary',    label: 'Legendary',    min: 4.5, avg: 6.3, max: 8.3,  color: '#f5993d' },
    { name: 'mythical',     label: 'Mythical',     min: 5.5, avg: 7.3, max: 9.3,  color: '#ff6bae' },
    { name: 'wild',         label: 'Wild',         min: 1.0, avg: 5.0, max: 10.0, color: '#228b22', flat: true },
    { name: 'divine',       label: 'Divine',       min: 6.5, avg: 8.3, max: 10.0, color: '#f61e1e' },
    { name: 'transcendent', label: 'Transcendent', min: 7.5, avg: 9.3, max: 10.0, color: '#8f1010' },
];
const TIER_NAMES = TIERS.map(t => t.name);

function tierByName(name) {
    const n = String(name ?? '').trim().toLowerCase();
    return TIERS.find(t => t.name === n) || TIERS.find(t => t.name === 'gold');
}

// Rarity classes (display only), ported from the fork.
const RARITY_CLASSES = [
    { max: 1.0,  name: 'Trash',       color: '#878d96' },
    { max: 2.0,  name: 'Common',      color: '#9c7e5a' },
    { max: 3.0,  name: 'Uncommon',    color: '#aed1d1' },
    { max: 4.0,  name: 'Rare',        color: '#11d939' },
    { max: 5.0,  name: 'Elite',       color: '#1172d9' },
    { max: 6.0,  name: 'Epic',        color: '#6811d9' },
    { max: 7.0,  name: 'Legendary',   color: '#f7d40a' },
    { max: 8.0,  name: 'Mythical',    color: '#fc61ff' },
    { max: 9.0,  name: 'Divine',      color: '#ff8c00' },
    { max: 99.0, name: 'Transcendent', color: '#ff0000' },
];

function rarityClassOf(r) {
    for (const c of RARITY_CLASSES) if (r < c.max) return c;
    return RARITY_CLASSES[RARITY_CLASSES.length - 1];
}

// extension_prompt_types = { NONE: -1, IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 }
// extension_prompt_roles = { SYSTEM: 0, USER: 1, ASSISTANT: 2 }
// Re-resolved at init via dynamic import, with these as fallback.
let EXT_PROMPT_TYPE_IN_CHAT = 1;
let EXT_PROMPT_ROLE = { system: 0, user: 1, assistant: 2 };

const SETTINGS_DEFAULTS = {
    history: [],        // [{ t, preset, advantage?, autoKept?, cards: [{category,name,rarity,source,tags,description,odds,pull}] }]
    autoInject: 'none', // 'none' | 'prompt' | 'chat'
    depth: 4,           // extension prompt depth (when injected into context)
    role: 'system',     // extension prompt role
    preset: 'gold',     // default ticket tier
    flat: false,        // uniform odds across the ticket's range (wild-style)
    panelOpen: false,   // extensions-panel drawer state, remembered across reloads
    filters: {
        hideNsfw: true,          // PG mode — hides NSFW entries (fork default: on)
        hideNoncon: true,        // only relevant when NSFW entries are visible
        hideTech: false,         // Sci-Fi filter — hides Tech entries
        classicFamiliars: false, // Classic Familiars — hides humanoid "character" familiars
    },
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const state = {
    pools: {},        // categoryId -> card[]
    loaded: false,
    loadError: false,
    lastOpts: { category: 'all', count: 1 },
    ui: {},           // cached DOM nodes
};

let S = null; // settings object (lives in SillyTavern extensionSettings)

function getContext() {
    return typeof SillyTavern !== 'undefined' && SillyTavern.getContext
        ? SillyTavern.getContext()
        : null;
}

function persistSettings() {
    const ctx = getContext();
    if (ctx?.saveSettingsDebounced) ctx.saveSettingsDebounced();
}

function toast(type, message) {
    if (typeof toastr !== 'undefined' && toastr[type]) toastr[type](message);
}

// ---------------------------------------------------------------------------
// List loading and parsing
// ---------------------------------------------------------------------------

// Entry header, fork format: "12. Name, 4.5, Source" (source optional).
// Legacy two-field headers ("12. Name, 4.5") still parse; a name may
// contain commas only when the rarity is the last field.
const ENTRY_RE = /^\s*\d+\s*\.\s*(.+?)\s*,\s*(\d+(?:\.\d+)?)\s*(?:,\s*(.*?))?\s*$/;

// Tokens that may appear on description lines. Legacy flags (Nsfw)(Noncon)
// (Character)(Tech), tree/gacha scope markers, thematic (Tag:name) /
// (Tags: a, b) lists, and (Meta:...) tree metadata (ignored by the gacha).
const TOKEN_RE = /\((Nsfw|Noncon|Character|Tech|Tree|Tome|Gacha)\)|\(\s*Tags?\s*:\s*([^)]*)\)|\(Meta:[^)]*\)/gi;

/** Collect token effects into the card and return the cleaned text. */
function stripTokens(text, card) {
    return String(text).replace(TOKEN_RE, (whole, plain, tagList) => {
        if (tagList != null && tagList.trim()) {
            for (let t of tagList.split(',')) {
                t = t.trim().toLowerCase();
                if (t) card.tags.push(t);
            }
        } else if (plain) {
            switch (plain.toLowerCase()) {
                case 'nsfw': card.nsfw = true; break;
                case 'noncon': card.noncon = true; break;
                case 'character': card.character = true; break;
                case 'tech': card.tech = true; break;
                case 'tree':
                case 'tome': card.treeOnly = true; break;
                case 'gacha': card.gachaOnly = true; break;
            }
        }
        return '';
    }).trim();
}

function newCard(categoryId, name, rarity, source) {
    return {
        category: categoryId,
        name,
        rarity,
        source: source || '',
        tags: [],
        description: '',
        nsfw: false,
        noncon: false,
        character: false,
        tech: false,
        treeOnly: false,
        gachaOnly: false,
    };
}

function parseList(text, categoryId) {
    const cards = [];
    let current = null;
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trimEnd();
        if (!line.trim()) continue;

        const m = line.match(ENTRY_RE);
        if (m) {
            if (current) cards.push(current);
            current = newCard(categoryId, m[1].trim(), parseFloat(m[2]), m[3]);
            continue;
        }

        if (!current) continue;
        let l = line;
        if (l.trim().startsWith('#')) {
            l = l.trim().replace(/^#+/, '');
        }
        l = stripTokens(l, current);
        current.description += (current.description ? '\n' : '') + l;
    }
    if (current) cards.push(current);
    return cards;
}

async function loadLists() {
    const pools = {};
    try {
        const results = await Promise.all(CATEGORIES.map(async (cat) => {
            const url = new URL(`./lists/${cat.id}.txt`, import.meta.url);
            const res = await fetch(url, { cache: 'no-cache' });
            if (!res.ok) throw new Error(`${cat.id}.txt: HTTP ${res.status}`);
            return [cat.id, parseList(await res.text(), cat.id)];
        }));
        for (const [id, cards] of results) pools[id] = cards;
        state.pools = pools;
        state.loaded = true;

        const total = Object.values(pools).reduce((sum, p) => sum + p.length, 0);
        if (total > 0) {
            console.debug(`[${EXTENSION_NAME}] loaded ${total} cards (${LISTS_VERSION})`);
        } else {
            state.loadError = true;
            console.error(`[${EXTENSION_NAME}] lists parsed to 0 cards`);
            toast('error', 'Chaos Gacha: lists appear empty.');
        }
    } catch (err) {
        state.loadError = true;
        console.error(`[${EXTENSION_NAME}] failed to load gacha lists`, err);
        toast('error', 'Chaos Gacha: could not load the local card lists.');
    }
    updateStats();
}

// ---------------------------------------------------------------------------
// Card-effect filters
// ---------------------------------------------------------------------------

/**
 * Card effects from the entry tags. F is a filters object:
 * { hideNsfw, hideNoncon, hideTech, classicFamiliars, tags[], notTags[],
 *   sources[], exclude[] }
 */
function cardExcluded(card, F) {
    // (Tree) entries are tree-only: they never roll in the gacha.
    if (card.treeOnly) return true;
    // Entries tagged 'deleted' are kept in the lists for data compatibility
    // but are retired content: they do not roll either.
    if (card.tags.includes('deleted')) return true;

    if (F.hideNsfw && (card.nsfw || card.tags.includes('nsfw'))) return true;
    if (F.hideNoncon && (card.noncon || card.tags.includes('noncon'))) return true;
    if (F.hideTech && (card.tech || card.tags.includes('tech'))) return true;
    if (F.classicFamiliars && card.category === 'familiar'
        && (card.character || card.tags.includes('character'))) return true;

    if (Array.isArray(F.tags) && F.tags.length) {
        for (const want of F.tags) if (!card.tags.includes(want)) return true;
    }
    if (Array.isArray(F.notTags) && F.notTags.length) {
        for (const t of F.notTags) if (card.tags.includes(t)) return true;
    }
    if (Array.isArray(F.sources) && F.sources.length && !F.sources.includes(card.source)) return true;
    if (Array.isArray(F.exclude) && F.exclude.length && F.exclude.includes(card.name)) return true;
    return false;
}

/** Build the filtered pool for a category ('all' = random non-empty category). */
function buildPool(categoryId, F) {
    if (categoryId && categoryId !== 'all') {
        const pool = (state.pools[categoryId] || []).filter(c => !cardExcluded(c, F));
        return pool.length ? { cat: categoryId, pool } : null;
    }
    // Random order so sparse filters (e.g. a rare thematic tag) still resolve
    // instead of failing on an empty pick (same as the fork's web app).
    const ids = CATEGORY_IDS.slice();
    for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    for (const id of ids) {
        const pool = state.pools[id].filter(c => !cardExcluded(c, F));
        if (pool.length) return { cat: id, pool };
    }
    return null;
}

// ---------------------------------------------------------------------------
// Roll engine (port of the fork's Gacha.py / web/js/gacha.js)
// ---------------------------------------------------------------------------

/**
 * Roll a target rarity inside [tier.min, tier.max], weighted toward
 * tier.avg: weight = 1 / 4^|avg - x| (uniform when flat).
 */
function rarityPull(tier, flat) {
    const k = flat ? 1 : 4;
    const vals = [];
    const weights = [];
    for (let i = 0; ; i++) {
        const x = Math.round((tier.min + i * 0.1) * 10) / 10;
        if (x >= tier.max) break;
        vals.push(x);
        weights.push(1 / Math.pow(k, Math.abs(tier.avg - x)));
    }
    let total = 0;
    for (const w of weights) total += w;
    let r = Math.random() * total;
    let acc = 0;
    for (let i = 0; i < vals.length; i++) {
        acc += weights[i];
        if (acc >= r) return Math.round((vals[i] + 0.1) * 10) / 10;
    }
    return Math.round((vals[vals.length - 1] + 0.1) * 10) / 10;
}

/** One wheel: pull a rarity, keep cards within ±0.2 (±1.0 when flat). */
function drawOne(pool, tier, flat) {
    const pull = rarityPull(tier, flat);
    const k = flat ? 1 : 4;
    const window = flat ? 1.0 : 0.2;
    const filt = pool.filter(c => Math.abs(c.rarity - pull) <= window);
    if (!filt.length) return null;
    const weights = filt.map(c => 1 / Math.pow(k, Math.abs(tier.avg - c.rarity)));
    let total = 0;
    for (const w of weights) total += w;
    let r = Math.random() * total;
    let acc = 0;
    for (let i = 0; i < filt.length; i++) {
        acc += weights[i];
        if (acc >= r) return { card: filt[i], weight: weights[i], pull };
    }
    return { card: filt[filt.length - 1], weight: weights[weights.length - 1], pull };
}

/** Roll result: a copy of the card plus the roll metadata. */
function makeResult(card, odds, pull) {
    return {
        category: card.category,
        name: card.name,
        rarity: card.rarity,
        source: card.source || '',
        tags: card.tags.slice(),
        description: card.description,
        odds,
        pull: Math.round(pull * 10) / 10,
    };
}

/** Single roll over a pool, with an optional name exclusion list. */
function rollOnce(pool, tier, flat, exclude) {
    const allowed = Array.isArray(exclude) && exclude.length
        ? pool.filter(c => !exclude.includes(c.name))
        : pool;
    if (!allowed.length) return null;

    const k = flat ? 1 : 4;
    let weightsum = 0;
    for (const c of allowed) {
        if (c.rarity <= tier.max && tier.min < c.rarity) {
            weightsum += 1 / Math.pow(k, Math.abs(tier.avg - c.rarity));
        }
    }
    if (weightsum <= 0) return null;

    for (let attempt = 0; attempt < 200; attempt++) {
        const hit = drawOne(allowed, tier, flat);
        if (hit) return makeResult(hit.card, (100 * hit.weight) / weightsum, hit.pull);
    }
    return null;
}

/**
 * Draw `count` wheels. When the pool has at least `count` distinct in-range
 * names, repeats are rejected so a batch always offers distinct prizes
 * (advantage wheels and multi-pulls both use this).
 */
function rollBatch(pool, tier, flat, count, baseExclude) {
    if (count <= 1) {
        const r = rollOnce(pool, tier, flat, baseExclude);
        return r ? [r] : null;
    }

    const k = flat ? 1 : 4;
    const inRange = pool.filter(c => c.rarity <= tier.max && tier.min < c.rarity);
    const distinct = new Set(inRange.map(c => c.name)).size;
    if (distinct < count) {
        // Not enough distinct options: independent wheels.
        const out = [];
        for (let i = 0; i < count; i++) {
            const r = rollOnce(pool, tier, flat, baseExclude);
            if (!r) break;
            out.push(r);
        }
        return out.length ? out : null;
    }

    const used = [];
    const out = [];
    for (let i = 0; i < count; i++) {
        let r = null;
        for (let attempt = 0; attempt < 40 && !r; attempt++) {
            r = rollOnce(pool, tier, flat, (baseExclude || []).concat(used));
            if (r && used.includes(r.name)) r = null;
        }
        if (!r) {
            // Weighted fallback over the remaining candidates.
            const remaining = inRange.filter(c =>
                !used.includes(c.name) && !(baseExclude || []).includes(c.name));
            if (!remaining.length) break;
            const weights = remaining.map(c => 1 / Math.pow(k, Math.abs(tier.avg - c.rarity)));
            let total = 0;
            for (const w of weights) total += w;
            let pick = Math.random() * total;
            let acc = 0;
            let idx = remaining.length - 1;
            for (let j = 0; j < remaining.length; j++) {
                acc += weights[j];
                if (acc >= pick) { idx = j; break; }
            }
            r = makeResult(remaining[idx], (100 * weights[idx]) / total, remaining[idx].rarity);
        }
        used.push(r.name);
        out.push(r);
    }
    return out.length ? out : null;
}

function clampCount(requested) {
    const n = Number.parseInt(String(requested), 10);
    if (Number.isNaN(n) || n < 1) return 1;
    if (n > MAX_ROLLS_PER_ROLL) {
        toast('info', `Chaos Gacha: multi-roll limited to ${MAX_ROLLS_PER_ROLL} cards for balance.`);
        return MAX_ROLLS_PER_ROLL;
    }
    return n;
}

function clampAdvantage(requested) {
    const n = Number.parseInt(String(requested), 10);
    if (Number.isNaN(n) || n < 1) return 1;
    if (n > MAX_ADVANTAGE) {
        toast('info', `Chaos Gacha: advantage limited to ${MAX_ADVANTAGE} wheels.`);
        return MAX_ADVANTAGE;
    }
    return n;
}

function pushHistory(entry) {
    S.history.unshift(entry);
    if (S.history.length > HISTORY_MAX) S.history.length = HISTORY_MAX;
    persistSettings();
}

/**
 * Core roll. opts:
 * { category, count, tierName, flat, advantage, silent, filters }
 * Returns { entry } (recorded), { entry, candidates } (silent auto-kept
 * advantage), { candidates, tier } (interactive advantage: nothing recorded
 * until the user keeps a card), or { error }.
 */
function executeRoll(opts) {
    if (!state.loaded) return { error: 'card lists are still loading, please try again in a moment.' };

    const tier = tierByName(opts.tierName ?? S.preset);
    const flat = !!tier.flat || !!(opts.flat ?? S.flat);
    const F = Object.assign({}, S.filters, opts.filters || {});
    const count = clampCount(opts.count ?? 1);
    const adv = clampAdvantage(opts.advantage ?? 1);
    const catId = opts.category ?? 'all';

    if (adv > 1) {
        if (!opts.silent && count > 1) {
            toast('info', 'Chaos Gacha: advantage rolls one prize at a time (pick from the wheels).');
        }
        const wheelsPerPrize = adv;
        const prizes = opts.silent ? count : 1;
        const cards = [];
        for (let p = 0; p < prizes; p++) {
            const built = buildPool(catId, F);
            if (!built) {
                if (!cards.length) return { error: 'no cards available for this category (check the filters).' };
                break;
            }
            const candidates = rollBatch(built.pool, tier, flat, wheelsPerPrize, null);
            if (!candidates) {
                if (!cards.length) return { error: 'could not find a match (try widening the range or loosening the filters).' };
                break;
            }
            if (opts.silent) {
                // Scripted advantage: auto-keep the highest-rarity wheel.
                candidates.sort((a, b) => b.rarity - a.rarity);
                cards.push(candidates[0]);
            } else {
                // Interactive advantage: nothing is recorded until the user keeps one.
                return { candidates, tier, autoKept: false };
            }
        }
        const entry = { t: Date.now(), preset: tier.name, advantage: wheelsPerPrize, autoKept: true, cards };
        pushHistory(entry);
        return { entry };
    }

    const cards = [];
    const used = [];
    for (let i = 0; i < count; i++) {
        const built = buildPool(catId, F);
        if (!built) {
            if (!cards.length) return { error: 'no cards available for this category (check the filters).' };
            break;
        }
        let r = rollOnce(built.pool, tier, flat, used);
        if (!r) r = rollOnce(built.pool, tier, flat, null);
        if (r) {
            used.push(r.name);
            cards.push(r);
        }
    }
    if (!cards.length) return { error: 'could not find a match (try widening the range or loosening the filters).' };

    const entry = { t: Date.now(), preset: tier.name, cards };
    pushHistory(entry);
    return { entry };
}

function getLastCard() {
    const lastRoll = S.history[0];
    if (!lastRoll || !lastRoll.cards?.length) return null;
    return lastRoll.cards[lastRoll.cards.length - 1];
}

// ---------------------------------------------------------------------------
// Formatting / injection
// ---------------------------------------------------------------------------

function catLabel(id) {
    const cat = CATEGORIES.find(c => c.id === id);
    return cat ? cat.label : id;
}

/** Compact single-line form used for AI context injection. */
function formatCardText(card) {
    const cls = rarityClassOf(card.rarity);
    const bits = [`${cls.name} ${catLabel(card.category)}`, card.rarity.toFixed(1)];
    if (typeof card.odds === 'number' && Number.isFinite(card.odds)) {
        bits.push(`${card.odds.toFixed(2)}% odds`);
    }
    if (card.source) bits.push(card.source);
    return `[Chaos Gacha | ${bits.join(' | ')}] ${card.name}: ${card.description}`;
}

function formatRollText(entry) {
    let out = '';
    if (entry.advantage > 1) {
        out += `Advantage x${entry.advantage}${entry.autoKept ? ' (auto-kept the highest-rarity wheel)' : ''}: kept ${entry.cards[0]?.name ?? '?'}\n`;
    }
    out += entry.cards.map(formatCardText).join('\n');
    return out;
}

/** Multi-line copy form (fork resultText style). */
function formatCardCopy(card) {
    const cls = rarityClassOf(card.rarity);
    const tags = card.tags.length ? `, #${card.tags.join(' #')}` : '';
    const source = card.source ? `, ${card.source}` : '';
    const odds = typeof card.odds === 'number' && Number.isFinite(card.odds)
        ? ` (${card.odds.toFixed(2)}% odds)` : '';
    return `${card.name} (${card.rarity.toFixed(1)}, ${cls.name}, ${catLabel(card.category)}${source}${tags})${odds}\n${card.description}`;
}

/** Inject a roll as an extension prompt (invisible, part of AI context). */
function injectToContext(entry) {
    const ctx = getContext();
    if (!ctx?.setExtensionPrompt) return;
    ctx.setExtensionPrompt(
        EXT_PROMPT_KEY,
        entry ? formatRollText(entry) : '',
        EXT_PROMPT_TYPE_IN_CHAT,
        Number(S.depth) || 4,
        false,
        EXT_PROMPT_ROLE[S.role] ?? EXT_PROMPT_ROLE.system,
    );
    toast('success', entry
        ? `Chaos Gacha: ${entry.cards.length} card(s) injected into AI context (depth ${S.depth}).`
        : 'Chaos Gacha: AI context injection removed.');
}

/** Send a roll to the chat as a visible user message. */
async function sendRollToChat(entry) {
    const ctx = getContext();
    if (!ctx?.addOneMessage || !ctx.chat) return;
    const message = {
        name: ctx.name1 ?? 'User',
        is_user: true,
        is_system: false,
        send_date: Date.now(),
        mes: formatRollText(entry),
    };
    ctx.chat.push(message);
    ctx.addOneMessage(message);
    if (typeof ctx.saveChat === 'function') await ctx.saveChat();
    toast('success', 'Chaos Gacha: results sent to chat.');
}

function copyToClipboard(text) {
    if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(
            () => toast('success', 'Card copied to clipboard.'),
            () => toast('error', 'Could not copy to clipboard.'),
        );
        return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    try {
        document.execCommand('copy');
        toast('success', 'Card copied to clipboard.');
    } catch {
        toast('error', 'Could not copy to clipboard.');
    }
    ta.remove();
}

// ---------------------------------------------------------------------------
// {{gacha_last}} macro
// ---------------------------------------------------------------------------

function registerGachaMacro() {
    const ctx = getContext();
    if (!ctx) return;

    const handler = () => {
        const card = getLastCard();
        return card ? formatCardText(card) : '';
    };

    // Modern macro engine (ST 1.19 / 1.20.1)
    if (ctx.macros?.register) {
        try {
            ctx.macros.register('gacha_last', {
                handler,
                description: 'Chaos Gacha: the last rolled card.',
                returns: 'The formatted last rolled card.',
            });
            return;
        } catch (err) {
            console.warn(`[${EXTENSION_NAME}] modern macro registration failed`, err);
        }
    }
    // Deprecated fallback (still present in 1.19 / 1.20.1)
    if (typeof ctx.registerMacro === 'function') {
        try {
            ctx.registerMacro('gacha_last', handler, 'Chaos Gacha: the last rolled card.');
        } catch (err) {
            console.warn(`[${EXTENSION_NAME}] fallback macro registration failed`, err);
        }
    }
}

// ---------------------------------------------------------------------------
// /gacha slash command
// ---------------------------------------------------------------------------

function registerSlashCommand() {
    const ctx = getContext();
    const { SlashCommandParser, SlashCommand, SlashCommandArgument, SlashCommandNamedArgument, ARGUMENT_TYPE } = ctx;
    if (!SlashCommandParser || !SlashCommand || !SlashCommandArgument || !SlashCommandNamedArgument || !ARGUMENT_TYPE) {
        console.warn(`[${EXTENSION_NAME}] slash command API unavailable`);
        return;
    }

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'gacha',
        aliases: ['chaosgacha', 'cg'],
        returns: 'The rolled cards as text.',
        helpString: `
<div class="slash-command-help">
    <div class="slash-command-title">/gacha — Chaos Gacha rolls</div>
    <div class="slash-command-subtitle">Roll cards from the Chaos Gacha lists (Bronzdeck / eternaldensity fork)</div>
    <div class="slash-command-example">
        <code>/gacha</code> — roll 1 card from a random category (Gold preset)
        <br><code>/gacha ability</code> — roll 1 Ability
        <br><code>/gacha ability 3</code> — roll 3 Abilities (max 10)
        <br><code>/gacha preset=diamond</code> — roll with a ticket tier (trash → transcendent, wild)
        <br><code>/gacha advantage=3</code> — roll 3 wheels, keep 1 (popup; silent=true auto-keeps the best)
        <br><code>/gacha tag=fire</code> — only roll entries with the thematic tag(s)
        <br><code>/gacha source=Fate</code> — only roll entries from a source
        <br><code>/gacha pg=false</code> — let NSFW entries roll this once (default: hidden)
        <br><code>/gacha noncon=false scifi=true classic=true</code> — per-roll filter overrides
        <br><code>/gacha flat=true</code> — uniform odds across the tier's range (wild-style)
        <br><code>/gacha inject=prompt</code> — roll + inject into AI context
        <br><code>/gacha inject=chat</code> — roll + send to chat
        <br><code>/gacha silent=true</code> — suppress the popup (scripting)
        <br><code>/gacha tiers</code> — list the ticket presets
        <br><code>/gacha history</code> — show roll history
        <br><code>/gacha clear</code> — clear roll history and context injection
        <br><code>/gacha last</code> — print the last rolled card (also {{gacha_last}})
        <br><code>/gacha send</code> — send the last roll to the chat
    </div>
</div>`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'count',
                description: 'How many cards to roll (1-10, default 1)',
                typeList: [ARGUMENT_TYPE.NUMBER],
                defaultValue: '1',
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'category',
                description: 'Category: ability, familiar, item, skill, trait, all',
                typeList: [ARGUMENT_TYPE.STRING],
                defaultValue: 'all',
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'preset',
                description: 'Ticket tier: trash, bronze, silver, gold, aluminium, platinum, diamond, legendary, mythical, wild, divine, transcendent',
                typeList: [ARGUMENT_TYPE.STRING],
                defaultValue: 'gold',
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'advantage',
                description: 'Advantage wheels per prize: roll N, keep 1 (1-10)',
                typeList: [ARGUMENT_TYPE.NUMBER],
                defaultValue: '1',
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'tag',
                description: 'Only roll entries with these thematic tag(s), comma-separated (e.g. fire,ocular)',
                typeList: [ARGUMENT_TYPE.STRING],
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'nottag',
                description: 'Exclude entries with these thematic tag(s), comma-separated',
                typeList: [ARGUMENT_TYPE.STRING],
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'source',
                description: 'Only roll entries from this source (e.g. Fate, Generic), comma-separated',
                typeList: [ARGUMENT_TYPE.STRING],
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'flat',
                description: 'Uniform odds across the tier range (wild-style)',
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                defaultValue: 'false',
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'pg',
                description: 'Override PG mode for this roll (true = hide NSFW, false = allow)',
                typeList: [ARGUMENT_TYPE.BOOLEAN],
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'noncon',
                description: 'Override the Noncon filter for this roll (true = hide)',
                typeList: [ARGUMENT_TYPE.BOOLEAN],
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'scifi',
                description: 'Override the Sci-Fi filter for this roll (true = hide Tech)',
                typeList: [ARGUMENT_TYPE.BOOLEAN],
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'classic',
                description: 'Override Classic Familiars for this roll (true = hide character familiars)',
                typeList: [ARGUMENT_TYPE.BOOLEAN],
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'inject',
                description: 'After rolling: prompt, chat, or none',
                typeList: [ARGUMENT_TYPE.STRING],
                defaultValue: 'none',
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'silent',
                description: 'Do not show the result popup (scripting; auto-keeps advantage)',
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                defaultValue: 'false',
            }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'Action (roll/history/clear/last/send/tiers/help), category (ability/familiar/item/skill/trait/all) or ticket tier (trash/bronze/.../transcendent)',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
            SlashCommandArgument.fromProps({
                description: 'How many cards to roll (1-10)',
                typeList: [ARGUMENT_TYPE.NUMBER],
                isRequired: false,
            }),
        ],
        callback: gachaCommand,
    }));
}

const BOOL_ARGS = { true: true, false: false, yes: true, no: false, on: true, off: false, '1': true, '0': false };

function parseBoolArg(value) {
    if (value == null) return null;
    return BOOL_ARGS[String(value).trim().toLowerCase()] ?? null;
}

function splitListArg(value) {
    return String(value ?? '').toLowerCase().split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
}

async function gachaCommand(namedArgs = {}, unnamedArgs = []) {
    const unnamed = (Array.isArray(unnamedArgs) ? unnamedArgs : [unnamedArgs])
        .filter(a => typeof a === 'string' && a.trim())
        .map(a => a.trim());

    let action = 'roll';
    let category = null;
    let tierName = null;
    let count = null;
    let advantage = null;

    for (const arg of unnamed) {
        const lower = arg.toLowerCase();
        if (['roll', 'history', 'clear', 'last', 'send', 'tiers', 'help'].includes(lower)) action = lower;
        else if (lower === 'all' || lower === 'random') category = 'all';
        else if (CATEGORY_IDS.includes(lower)) category = lower;
        else if (TIER_NAMES.includes(lower)) tierName = lower;
        else if (/^\d+$/.test(arg)) count = Number.parseInt(arg, 10);
    }

    if (typeof namedArgs.category === 'string' && namedArgs.category.trim()) {
        const c = namedArgs.category.trim().toLowerCase();
        if (c === 'all' || c === 'random' || CATEGORY_IDS.includes(c)) category = c;
    }
    if (typeof namedArgs.preset === 'string' && namedArgs.preset.trim()) {
        const p = namedArgs.preset.trim().toLowerCase();
        if (TIER_NAMES.includes(p)) tierName = p;
    }
    if (namedArgs.count != null) count = Number.parseInt(String(namedArgs.count), 10);
    if (namedArgs.advantage != null) advantage = Number.parseInt(String(namedArgs.advantage), 10);
    const silent = String(namedArgs.silent ?? 'false').toLowerCase() === 'true';
    const flat = parseBoolArg(namedArgs.flat);
    const inject = typeof namedArgs.inject === 'string' && namedArgs.inject.trim()
        ? namedArgs.inject.trim().toLowerCase()
        : null;

    // Per-roll filter overrides.
    const filters = {};
    const pg = parseBoolArg(namedArgs.pg);
    if (pg != null) filters.hideNsfw = pg;
    const noncon = parseBoolArg(namedArgs.noncon);
    if (noncon != null) filters.hideNoncon = noncon;
    const scifi = parseBoolArg(namedArgs.scifi);
    if (scifi != null) filters.hideTech = scifi;
    const classic = parseBoolArg(namedArgs.classic);
    if (classic != null) filters.classicFamiliars = classic;
    if (typeof namedArgs.tag === 'string' && namedArgs.tag.trim()) filters.tags = splitListArg(namedArgs.tag);
    if (typeof namedArgs.nottag === 'string' && namedArgs.nottag.trim()) filters.notTags = splitListArg(namedArgs.nottag);
    if (typeof namedArgs.source === 'string' && namedArgs.source.trim()) {
        filters.sources = String(namedArgs.source).split(',').map(s => s.trim()).filter(Boolean);
    }

    switch (action) {
        case 'help':
            return 'Chaos Gacha — usage: /gacha [roll|history|clear|last|send|tiers] [all|ability|familiar|item|skill|trait] '
                + '[trash|bronze|silver|gold|aluminium|platinum|diamond|legendary|mythical|wild|divine|transcendent] [1-10] '
                + '(named args: count=, category=, preset=, advantage=, tag=, nottag=, source=, flat=, pg=, noncon=, scifi=, classic=, inject=prompt|chat|none, silent=true). '
                + 'The last rolled card is also available as {{gacha_last}}.';

        case 'tiers':
            return 'Chaos Gacha ticket presets (min / avg / max rarity):\n'
                + TIERS.map(t => `  ${t.label}${t.flat ? ' (wild: uniform odds)' : ''}: ${t.min} / ${t.avg} / ${t.max}`).join('\n');

        case 'history':
            openHistoryPopup();
            return `Chaos Gacha: showing ${S.history.length} recorded roll(s).`;

        case 'clear':
            clearHistory();
            return 'Chaos Gacha: roll history cleared and AI context injection removed.';

        case 'last': {
            const card = getLastCard();
            return card ? formatCardText(card) : 'Chaos Gacha: no cards rolled yet.';
        }

        case 'send': {
            const entry = S.history[0];
            if (!entry) return 'Chaos Gacha: no cards rolled yet.';
            await sendRollToChat(entry);
            return formatRollText(entry);
        }

        default: { // roll
            const result = executeRoll({
                category: category ?? 'all',
                count: count ?? 1,
                tierName,
                flat,
                advantage: advantage ?? 1,
                silent,
                filters,
            });
            if (result.error) return `Chaos Gacha: ${result.error}`;

            state.lastOpts = {
                category: category ?? 'all',
                count: count ?? 1,
                tierName: tierName ?? S.preset,
                flat,
                advantage: advantage ?? 1,
                silent,
                filters,
            };

            if (result.candidates && !result.entry) {
                // Interactive advantage: nothing recorded until the user keeps one.
                showChoicePopup(result.candidates, result.tier, state.lastOpts);
                updateStats();
                return `Chaos Gacha: Advantage x${result.candidates.length} wheels landed — keep one in the popup (nothing is recorded until you pick):\n`
                    + result.candidates.map(formatCardText).join('\n');
            }

            const mode = inject ?? S.autoInject;
            if (mode === 'prompt') injectToContext(result.entry);
            else if (mode === 'chat') await sendRollToChat(result.entry);

            if (!silent) showRollPopup(result.entry, state.lastOpts);
            updateStats();
            return formatRollText(result.entry);
        }
    }
}

function clearHistory() {
    S.history = [];
    injectToContext(null);
    persistSettings();
    updateStats();
    toast('success', 'Chaos Gacha: history cleared.');
}

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
}

const MAX_TAG_PILLS = 6;

function cardHtml(card, idx = 0, opts = {}) {
    const cls = rarityClassOf(card.rarity);
    const tierSlug = cls.name.toLowerCase();
    const shownTags = card.tags.slice(0, MAX_TAG_PILLS);
    const moreTags = card.tags.length - shownTags.length;
    const tags = shownTags.length
        ? `<div class="cg-card-tags">${shownTags.map(t => `<span class="cg-tag">${escapeHtml(t)}</span>`).join('')}${moreTags > 0 ? `<span class="cg-tag cg-tag-more">+${moreTags}</span>` : ''}</div>`
        : '';
    const source = card.source ? `<span class="cg-src">${escapeHtml(card.source)}</span>` : '';
    const odds = typeof card.odds === 'number' && Number.isFinite(card.odds)
        ? `<span class="cg-odds">${card.odds.toFixed(2)}% odds</span>`
        : '';
    let statePill = '';
    if (opts.choice) statePill = `<button class="cg-btn cg-btn-mini cg-keep" data-keep="${idx}" title="Keep this card and discard the other wheels">Keep</button>`;
    else if (opts.state === 'kept') statePill = `<span class="cg-kept-pill">★ Kept</span>`;
    else if (opts.state === 'discarded') statePill = `<span class="cg-kept-pill cg-discarded-pill">discarded</span>`;

    const copyText = formatCardCopy(card);
    return `
<div class="cg-card cg-r-${tierSlug}${opts.state ? ` cg-${opts.state}` : ''}" style="animation-delay:${idx * 0.08}s" title="Click to copy" data-copy="${escapeHtml(copyText)}">
    <div class="cg-card-top">
        <span class="cg-cat">${escapeHtml(cls.name)} · ${escapeHtml(catLabel(card.category))}</span>
        <span class="cg-rar">Rarity ${card.rarity.toFixed(1)}</span>
    </div>
    <div class="cg-card-name">${escapeHtml(card.name)}</div>
    <div class="cg-card-meta">${odds}${source}${statePill}</div>
    ${tags}
    <div class="cg-card-desc">${escapeHtml(card.description)}</div>
</div>`;
}

function ensureOverlay() {
    let overlay = document.getElementById('cg_overlay');
    if (overlay) return overlay;

    overlay = document.createElement('div');
    overlay.id = 'cg_overlay';
    overlay.className = 'cg-overlay';
    overlay.style.display = 'none';
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeOverlay();
    });
    document.body.append(overlay);

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && overlay.style.display !== 'none') closeOverlay();
    });

    return overlay;
}

function closeOverlay() {
    const overlay = document.getElementById('cg_overlay');
    if (overlay) {
        overlay.style.display = 'none';
        overlay.innerHTML = '';
    }
}

function modalShell(innerHtml) {
    const ctx = getContext();
    const mobile = typeof ctx?.isMobile === 'function' && ctx.isMobile();
    const overlay = ensureOverlay();
    overlay.className = `cg-overlay${mobile ? ' cg-mobile' : ''}`;
    overlay.innerHTML = `
<div class="cg-modal">
    ${innerHtml}
    <div class="cg-modal-footer">
        Gacha lists &copy; <a href="${LISTS_URL_ORIG}" target="_blank" rel="noopener">Bronzdeck</a>,
        updated by the <a href="${LISTS_URL}" target="_blank" rel="noopener">eternaldensity fork</a> — ${LISTS_VERSION}
    </div>
</div>`;
    overlay.style.display = 'flex';

    overlay.querySelectorAll('[data-copy]').forEach(el =>
        el.addEventListener('click', (e) => {
            if (e.target.closest('.cg-keep')) return;
            copyToClipboard(el.dataset.copy ?? '');
        }));
    overlay.querySelectorAll('[data-close]').forEach(el =>
        el.addEventListener('click', closeOverlay));
    return overlay;
}

function showRollPopup(entry, opts) {
    const preset = tierByName(entry.preset);
    const overlay = modalShell(`
    <div class="cg-modal-header">
        <span class="cg-modal-title"><i class="fa-solid fa-dice-d20"></i> Chaos Gacha — ${escapeHtml(preset.label)} ticket</span>
        <button class="cg-modal-x" data-close title="Close">&times;</button>
    </div>
    <div class="cg-modal-sub">${entry.cards.length} card${entry.cards.length > 1 ? 's' : ''} — ${new Date(entry.t).toLocaleString()}${entry.advantage > 1 ? ` — ⚡ Advantage x${entry.advantage}${entry.autoKept ? ' (auto-kept best)' : ''}` : ''}</div>
    <div class="cg-cards">${entry.cards.map((c, i) => cardHtml(c, i)).join('')}</div>
    <div class="cg-modal-actions">
        <button class="cg-btn" data-act="again" title="Roll the same amount again">Roll again</button>
        <button class="cg-btn" data-act="chat" title="Send the results to the chat as a message">Send to chat</button>
        <button class="cg-btn" data-act="prompt" title="Keep the results in the AI context (extension prompt)">Keep in AI context</button>
        <button class="cg-btn cg-btn-ghost" data-close>Close</button>
    </div>`);

    overlay.querySelector('[data-act="again"]').addEventListener('click', () => {
        closeOverlay();
        triggerRoll(opts);
    });
    overlay.querySelector('[data-act="chat"]').addEventListener('click', () => sendRollToChat(entry));
    overlay.querySelector('[data-act="prompt"]').addEventListener('click', () => injectToContext(entry));
}

/**
 * Advantage choice popup: N wheels landed, nothing is recorded until the
 * user keeps one (the kept card is the result, not simply the highest
 * rarity — same rule as the fork).
 */
function showChoicePopup(candidates, tier, opts) {
    const n = candidates.length;
    const overlay = modalShell(`
    <div class="cg-modal-header">
        <span class="cg-modal-title"><i class="fa-solid fa-bolt"></i> Advantage x${n}</span>
        <button class="cg-modal-x" data-close title="Close">&times;</button>
    </div>
    <div class="cg-modal-sub">${n} wheels landed on a ${escapeHtml(tier.label)} ticket — keep the one you want. Nothing is recorded until you pick.</div>
    <div class="cg-cards">${candidates.map((c, i) => cardHtml(c, i, { choice: true })).join('')}</div>
    <div class="cg-modal-actions">
        <button class="cg-btn" data-act="again" title="Roll the same wheels again">Roll again</button>
        <button class="cg-btn cg-btn-ghost" data-close title="Close without keeping anything">Close without keeping</button>
    </div>`);

    overlay.querySelector('[data-act="again"]').addEventListener('click', () => {
        closeOverlay();
        triggerRoll(opts);
    });

    const keep = (idx) => {
        const kept = candidates[idx];
        if (!kept) return;
        const entry = { t: Date.now(), preset: tier.name, advantage: n, cards: [kept] };
        pushHistory(entry);

        // Re-render the batch with the kept card highlighted.
        const cards = candidates.map((c, i) => cardHtml(c, i, { state: i === idx ? 'kept' : 'discarded' })).join('');
        overlay.querySelector('.cg-cards').innerHTML = cards;
        overlay.querySelector('.cg-modal-sub').textContent = `Kept ${kept.name} (${kept.rarity.toFixed(1)}) from ${n} wheels.`;
        wireCopyHandlers(overlay);
        const actions = overlay.querySelector('.cg-modal-actions');
        actions.innerHTML = `
        <button class="cg-btn" data-act="again" title="Roll the same wheels again">Roll again</button>
        <button class="cg-btn" data-act="chat" title="Send the kept card to the chat">Send to chat</button>
        <button class="cg-btn" data-act="prompt" title="Keep the card in the AI context">Keep in AI context</button>
        <button class="cg-btn cg-btn-ghost" data-close>Close</button>`;
        actions.querySelector('[data-act="again"]').addEventListener('click', () => {
            closeOverlay();
            triggerRoll(opts);
        });
        actions.querySelector('[data-act="chat"]').addEventListener('click', () => sendRollToChat(entry));
        actions.querySelector('[data-act="prompt"]').addEventListener('click', () => injectToContext(entry));
        actions.querySelector('[data-close]').addEventListener('click', closeOverlay);

        const mode = S.autoInject;
        if (mode === 'prompt') injectToContext(entry);
        else if (mode === 'chat') sendRollToChat(entry);
        updateStats();
        toast('success', `Chaos Gacha: kept ${kept.name} (of ${n} wheels).`);
    };

    overlay.querySelectorAll('.cg-keep').forEach(btn =>
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            keep(Number(btn.dataset.keep));
        }));
}

function wireCopyHandlers(overlay) {
    overlay.querySelectorAll('[data-copy]').forEach(el =>
        el.addEventListener('click', (e) => {
            if (e.target.closest('.cg-keep')) return;
            copyToClipboard(el.dataset.copy ?? '');
        }));
}

function openHistoryPopup() {
    const entries = S.history;
    const body = entries.length
        ? entries.map((entry, ei) => `
    <div class="cg-hentry">
        <div class="cg-hentry-head">
            <span class="cg-htime">${new Date(entry.t).toLocaleString()} · ${escapeHtml(tierByName(entry.preset).label)}${entry.advantage > 1 ? ` · ⚡x${entry.advantage}` : ''}</span>
            <span class="cg-hcount">${entry.cards.length} card${entry.cards.length > 1 ? 's' : ''}</span>
        </div>
        <div class="cg-hcards">${entry.cards.map((c, ci) => cardHtml(c, ci)).join('')}</div>
        <div class="cg-hentry-actions">
            <button class="cg-btn cg-btn-mini" data-entry="${ei}" data-act="h-chat">To chat</button>
            <button class="cg-btn cg-btn-mini" data-entry="${ei}" data-act="h-prompt">To AI context</button>
        </div>
    </div>`).join('')
        : '<div class="cg-hempty">No rolls recorded yet. Try /gacha or the Roll button.</div>';

    const overlay = modalShell(`
    <div class="cg-modal-header">
        <span class="cg-modal-title"><i class="fa-solid fa-clock-rotate-left"></i> Roll History</span>
        <button class="cg-modal-x" data-close title="Close">&times;</button>
    </div>
    <div class="cg-modal-sub">${entries.length} roll${entries.length === 1 ? '' : 's'} recorded (most recent first, latest 100 kept). Click a card to copy it.</div>
    <div class="cg-history">${body}</div>
    <div class="cg-modal-actions">
        <button class="cg-btn" data-act="clear">Clear history</button>
        <button class="cg-btn cg-btn-ghost" data-close>Close</button>
    </div>`);

    overlay.querySelector('[data-act="clear"]')?.addEventListener('click', () => {
        clearHistory();
        openHistoryPopup();
    });
    overlay.querySelectorAll('[data-entry]').forEach(btn =>
        btn.addEventListener('click', () => {
            const entry = S.history[Number(btn.dataset.entry)];
            if (!entry) return;
            if (btn.dataset.act === 'h-chat') sendRollToChat(entry);
            else if (btn.dataset.act === 'h-prompt') injectToContext(entry);
        }));
}

// ---------------------------------------------------------------------------
// Extensions panel
// ---------------------------------------------------------------------------

function buildPanel() {
    const anchor = document.querySelector('#extensions_settings2') ?? document.querySelector('#extensions_settings');
    if (!anchor) {
        console.warn(`[${EXTENSION_NAME}] extensions settings container not found`);
        return;
    }

    const root = document.createElement('div');
    root.className = 'cg-panel';
    root.innerHTML = `
<div class="inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
        <b>Chaos Gacha</b>
        <div class="inline-drawer-icon fa-solid fa-dice-d20"></div>
    </div>
    <div class="inline-drawer-content">
        <label class="cg-label">Ticket preset and category</label>
        <div class="cg-row">
            <select id="cg_preset" class="text_pole" title="Ticket tier: rolls inside its min/max rarity around its average">
                ${TIERS.map(t => `<option value="${t.name}">${t.label} (avg ${t.avg})${t.flat ? ' — wild' : ''}</option>`).join('')}
            </select>
            <select id="cg_category" class="text_pole" title="Which category to roll from">
                <option value="all">All (random category per card)</option>
                ${CATEGORIES.map(c => `<option value="${c.id}">${c.label}</option>`).join('')}
            </select>
        </div>
        <div class="cg-row">
            <select id="cg_count" class="text_pole" title="Cards per roll (max 10 for balance)">
                ${Array.from({ length: MAX_ROLLS_PER_ROLL }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('')}
            </select>
            <select id="cg_advantage" class="text_pole" title="Advantage wheels per prize: roll N, keep 1 in the popup">
                <option value="1">Advantage x1</option>
                ${Array.from({ length: MAX_ADVANTAGE - 1 }, (_, i) => `<option value="${i + 2}">x${i + 2}</option>`).join('')}
            </select>
        </div>
        <div class="cg-row cg-actions">
            <button id="cg_roll" class="cg-btn cg-btn-primary menu_button">
                <i class="fa-solid fa-dice-d20"></i> Roll
            </button>
            <button id="cg_history" class="cg-btn menu_button" title="Roll history">
                <i class="fa-solid fa-clock-rotate-left"></i> History
            </button>
        </div>
        <label class="cg-label">Card effect filters</label>
        <label class="checkbox cg-label" title="PG mode: NSFW entries never roll (fork default: on)">
            <input id="cg_pg" type="checkbox">
            <span>PG mode (hide NSFW entries)</span>
        </label>
        <label class="checkbox cg-label" id="cg_noncon_row" title="Hide Noncon entries (only relevant when PG mode is off)">
            <input id="cg_noncon" type="checkbox">
            <span>Hide Noncon entries</span>
        </label>
        <label class="checkbox cg-label" title="Sci-Fi filter: Tech entries never roll (for pre-modern worlds)">
            <input id="cg_scifi" type="checkbox">
            <span>No Sci-Fi (hide Tech entries)</span>
        </label>
        <label class="checkbox cg-label" title="Classic Familiars: humanoid 'character' familiars never roll">
            <input id="cg_classic" type="checkbox">
            <span>Classic Familiars (hide character familiars)</span>
        </label>
        <label class="checkbox cg-label" title="Uniform odds across the ticket's rarity range instead of weighting toward its average">
            <input id="cg_flat" type="checkbox">
            <span>Uniform odds (wild-style rolls)</span>
        </label>
        <label class="cg-label">After rolling</label>
        <div class="cg-row">
            <select id="cg_auto_inject" class="text_pole" title="What happens with the results after a roll">
                <option value="none">Show popup only</option>
                <option value="prompt">Inject into AI context</option>
                <option value="chat">Send to chat as message</option>
            </select>
        </div>
        <div class="cg-row cg-inline">
            <span class="cg-label-inline">Context depth</span>
            <input id="cg_depth" type="number" min="0" max="16" step="1" class="text_pole" title="Injection depth for the AI context prompt">
        </div>
        <div class="cg-links">
            <a id="cg_clear_ctx" title="Remove the gacha injection from the AI context">Remove AI context injection</a>
        </div>
        <div class="cg-stats" id="cg_stats">Loading card lists…</div>
        <div class="cg-credit">
            Gacha lists &copy; <a href="${LISTS_URL_ORIG}" target="_blank" rel="noopener">Bronzdeck</a>,
            updated by the <a href="${LISTS_URL}" target="_blank" rel="noopener">eternaldensity fork</a>
        </div>
    </div>
</div>`;
    anchor.append(root);

    // Drawer state: own the toggle so SillyTavern's global inline-drawer
    // handler does not slideToggle it into a different state, and remember
    // the choice in S.panelOpen so a collapsed drawer stays collapsed on
    // reload (and an open one stays open).
    const drawerContent = root.querySelector('.inline-drawer-content');
    const drawerToggle = root.querySelector('.inline-drawer-toggle');
    const drawerIcon = root.querySelector('.inline-drawer-icon');
    const applyDrawerState = (open) => {
        drawerContent.classList.toggle('is-open', open);
        if (drawerIcon) {
            drawerIcon.classList.toggle('up', open);
            drawerIcon.classList.toggle('down', !open);
        }
    };
    drawerToggle.addEventListener('click', (event) => {
        event.stopPropagation();
        S.panelOpen = !S.panelOpen;
        applyDrawerState(S.panelOpen);
        persistSettings();
    });
    applyDrawerState(!!S.panelOpen);

    state.ui.preset = root.querySelector('#cg_preset');
    state.ui.category = root.querySelector('#cg_category');
    state.ui.count = root.querySelector('#cg_count');
    state.ui.advantage = root.querySelector('#cg_advantage');
    state.ui.autoInject = root.querySelector('#cg_auto_inject');
    state.ui.depth = root.querySelector('#cg_depth');
    state.ui.pg = root.querySelector('#cg_pg');
    state.ui.noncon = root.querySelector('#cg_noncon');
    state.ui.nonconRow = root.querySelector('#cg_noncon_row');
    state.ui.scifi = root.querySelector('#cg_scifi');
    state.ui.classic = root.querySelector('#cg_classic');
    state.ui.flat = root.querySelector('#cg_flat');

    // Restore persisted settings into the controls
    state.ui.preset.value = tierByName(S.preset).name;
    state.ui.category.value = 'all';
    state.ui.autoInject.value = S.autoInject;
    state.ui.depth.value = String(S.depth);
    state.ui.pg.checked = !!S.filters.hideNsfw;
    state.ui.noncon.checked = !!S.filters.hideNoncon;
    state.ui.scifi.checked = !!S.filters.hideTech;
    state.ui.classic.checked = !!S.filters.classicFamiliars;
    state.ui.flat.checked = !!S.flat;
    updateNonconRow();

    const changeFilter = (key, input) => input.addEventListener('change', () => {
        S.filters[key] = input.checked;
        persistSettings();
        if (key === 'hideNsfw') updateNonconRow();
        updateStats();
    });
    changeFilter('hideNsfw', state.ui.pg);
    changeFilter('hideNoncon', state.ui.noncon);
    changeFilter('hideTech', state.ui.scifi);
    changeFilter('classicFamiliars', state.ui.classic);

    state.ui.preset.addEventListener('change', () => {
        S.preset = tierByName(state.ui.preset.value).name;
        persistSettings();
    });
    state.ui.flat.addEventListener('change', () => {
        S.flat = state.ui.flat.checked;
        persistSettings();
    });
    state.ui.autoInject.addEventListener('change', () => {
        S.autoInject = state.ui.autoInject.value;
        persistSettings();
    });
    state.ui.depth.addEventListener('change', () => {
        const d = Number.parseInt(state.ui.depth.value, 10);
        S.depth = Number.isNaN(d) ? 4 : Math.min(16, Math.max(0, d));
        state.ui.depth.value = String(S.depth);
        persistSettings();
    });

    root.querySelector('#cg_roll').addEventListener('click', () => {
        triggerRoll({
            category: state.ui.category.value,
            count: Number.parseInt(state.ui.count.value, 10) || 1,
            tierName: state.ui.preset.value,
            advantage: Number.parseInt(state.ui.advantage.value, 10) || 1,
        });
    });
    root.querySelector('#cg_history').addEventListener('click', openHistoryPopup);
    root.querySelector('#cg_clear_ctx').addEventListener('click', (e) => {
        e.preventDefault();
        injectToContext(null);
    });

    updateStats();
}

function updateNonconRow() {
    // The Noncon toggle only matters once NSFW content itself is allowed in.
    if (state.ui.nonconRow) {
        state.ui.nonconRow.style.display = state.ui.pg.checked ? 'none' : '';
    }
}

function triggerRoll(opts) {
    if (!state.loaded) {
        toast(state.loadError ? 'error' : 'info', state.loadError
            ? 'Chaos Gacha: card lists failed to load. Check the console for details.'
            : 'Chaos Gacha: card lists are still loading, one moment…');
        return;
    }
    const result = executeRoll(opts);
    if (result.error) {
        toast('error', `Chaos Gacha: ${result.error}`);
        return;
    }

    state.lastOpts = {
        category: opts.category ?? 'all',
        count: opts.count ?? 1,
        tierName: opts.tierName ?? S.preset,
        flat: opts.flat,
        advantage: opts.advantage ?? 1,
        filters: opts.filters,
    };

    if (result.candidates && !result.entry) {
        showChoicePopup(result.candidates, result.tier, state.lastOpts);
        updateStats();
        return;
    }

    const mode = S.autoInject;
    if (mode === 'prompt') injectToContext(result.entry);
    else if (mode === 'chat') sendRollToChat(result.entry);

    showRollPopup(result.entry, state.lastOpts);
    updateStats();
}

function updateStats() {
    const el = state.ui.stats ?? document.getElementById('cg_stats');
    if (!el) return;
    if (!state.loaded) {
        el.textContent = state.loadError ? 'Card lists failed to load.' : 'Loading card lists…';
        return;
    }
    const F = S ? S.filters : SETTINGS_DEFAULTS.filters;
    let total = 0;
    let available = 0;
    for (const id of CATEGORY_IDS) {
        const pool = state.pools[id] || [];
        total += pool.length;
        available += pool.filter(c => !cardExcluded(c, F)).length;
    }
    el.textContent = `${available} rollable cards of ${total} total (filters hide ${total - available}) — `
        + `${S.history.length} roll${S.history.length === 1 ? '' : 's'} in history.`;
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

async function init() {
    const ctx = getContext();
    if (!ctx) {
        console.error(`[${EXTENSION_NAME}] SillyTavern.getContext() is not available. This extension requires SillyTavern 1.19+ or TauriTavern.`);
        return;
    }

    // Settings (+ migration from v1.0 settings)
    const old = ctx.extensionSettings[SETTINGS_KEY] || {};
    ctx.extensionSettings[SETTINGS_KEY] = Object.assign({}, SETTINGS_DEFAULTS, old);
    S = ctx.extensionSettings[SETTINGS_KEY];
    if (!Array.isArray(S.history)) S.history = [];
    S.filters = Object.assign({}, SETTINGS_DEFAULTS.filters, old.filters || {});
    if (!TIERS.find(t => t.name === S.preset)) S.preset = 'gold';
    // Migrate the old 'weighted' toggle: unweighted rolls become flat rolls.
    if ('weighted' in S && !('flat' in old)) {
        S.flat = S.weighted === false;
        delete S.weighted;
    }

    // Resolve the extension prompt enums from the host app when possible
    // (verified identical in ST 1.19.1 and 1.20.1; fallback values match).
    try {
        const st = await import('../../../../script.js');
        if (st?.extension_prompt_types && typeof st.extension_prompt_types.IN_CHAT === 'number') {
            EXT_PROMPT_TYPE_IN_CHAT = st.extension_prompt_types.IN_CHAT;
        }
        if (st?.extension_prompt_roles) {
            EXT_PROMPT_ROLE = st.extension_prompt_roles;
        }
    } catch {
        // keep fallback constants
    }

    if (document.readyState === 'loading') {
        await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
    }

    buildPanel();
    registerSlashCommand();
    registerGachaMacro();
    await loadLists();
}

init().catch(err => console.error(`[${EXTENSION_NAME}] init failed`, err));

// Exposed for automated tests only (no SillyTavern dependency at import time).
export const __chaosGachaInternals = {
    parseList,
    stripTokens,
    cardExcluded,
    buildPool,
    rarityPull,
    drawOne,
    rollOnce,
    rollBatch,
    executeRoll,
    makeResult,
    tierByName,
    rarityClassOf,
    TIERS,
    TIER_NAMES,
    RARITY_CLASSES,
    SETTINGS_DEFAULTS,
    MAX_ROLLS_PER_ROLL,
    MAX_ADVANTAGE,
};
