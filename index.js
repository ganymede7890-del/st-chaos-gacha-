/**
 * Chaos Gacha — a SillyTavern / TauriTavern extension
 *
 * Roll cards from Bronzdeck's Chaos Gacha lists (v1.0.3):
 * https://github.com/Bronzdeck/ChaosGacha
 *
 * Targets: SillyTavern 1.19 – 1.20.1 and TauriTavern 2.5.1 (Canary, ST 1.19 base).
 * ES module + SillyTavern.getContext() only. No classic-script compatibility.
 *
 * Features:
 *  - /gacha slash command (also reachable from the wand menu)
 *  - Roll button in the extensions panel + mobile-friendly result popup
 *  - Roll history (persisted, last 100 rolls)
 *  - {{gacha_last}} macro
 *  - Inject the rolled card into the AI context (extension prompt) or the chat
 *  - Multi-roll capped at 5 cards per roll, rarity-weighted (toggleable)
 *
 * The gacha lists are the work of Bronzdeck and are bundled locally in ./lists/.
 */
'use strict';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const EXTENSION_NAME = 'chaos-gacha';
const EXT_PROMPT_KEY = 'chaos_gacha_last';
const SETTINGS_KEY = 'chaosGacha';
const HISTORY_MAX = 100;
const MAX_ROLLS_PER_ROLL = 5; // balance cap: at most 5 cards per roll
const LISTS_VERSION = 'v1.0.3';
const LISTS_URL = 'https://github.com/Bronzdeck/ChaosGacha';

const CATEGORIES = [
    { id: 'ability', label: 'Ability' },
    { id: 'familiar', label: 'Familiar' },
    { id: 'item', label: 'Item' },
    { id: 'skill', label: 'Skill' },
    { id: 'trait', label: 'Trait' },
];
const CATEGORY_IDS = CATEGORIES.map(c => c.id);

// Mirrors SillyTavern 1.19–1.20.1 (public/script.js):
// extension_prompt_types = { NONE: -1, IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 }
// extension_prompt_roles = { SYSTEM: 0, USER: 1, ASSISTANT: 2 }
// Re-resolved at init via dynamic import, with these as fallback.
let EXT_PROMPT_TYPE_IN_CHAT = 1;
let EXT_PROMPT_ROLE = { system: 0, user: 1, assistant: 2 };

const SETTINGS_DEFAULTS = {
    history: [],      // [{ t: timestamp, cards: [{category,name,rarity,tags,description}] }]
    autoInject: 'none', // 'none' | 'prompt' | 'chat'
    weighted: true,   // rarity-weighted rolls
    depth: 4,         // extension prompt depth (when injected into context)
    role: 'system',   // extension prompt role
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

// Entry line: "12. Some Name, 4.5"  (name may itself contain commas)
const ENTRY_RE = /^\s*\d+\s*\.\s*(.+)\s*,\s*(\d+(?:\.\d+)?)\s*$/;
// Leading tags on the '#' description line: "#(Nsfw)(Character)Description..."
const TAG_RE = /^\((Nsfw|Character|Tech)\)/i;

function parseList(text, categoryId) {
    const cards = [];
    let current = null;
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trimEnd();
        if (!line.trim()) continue;

        const m = line.match(ENTRY_RE);
        if (m) {
            if (current) cards.push(current);
            current = {
                category: categoryId,
                name: m[1].trim(),
                rarity: parseFloat(m[2]),
                tags: [],
                description: '',
            };
            continue;
        }

        if (!current) continue;
        let l = line.trim();
        if (l.startsWith('#')) {
            l = l.slice(1);
            let tag;
            while ((tag = l.match(TAG_RE)) !== null) {
                const name = tag[1].toLowerCase();
                current.tags.push(name === 'nsfw' ? 'Nsfw' : name === 'tech' ? 'Tech' : 'Character');
                l = l.slice(tag[0].length);
            }
            l = l.trim();
        }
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
// Roll engine
// ---------------------------------------------------------------------------

/**
 * Weight of a card for rarity-weighted rolls: (11 - rarity)^2.
 * A 9.9-rarity card is ~100x rarer than a 0.1-rarity card within its pool.
 */
function cardWeight(card) {
    return Math.pow(Math.max(11 - card.rarity, 0.1), 2);
}

function pickCard(pool, weighted) {
    if (!weighted) return pool[Math.floor(Math.random() * pool.length)];
    let total = 0;
    const weights = pool.map(c => { const w = cardWeight(c); total += w; return w; });
    let r = Math.random() * total;
    for (let i = 0; i < pool.length; i++) {
        r -= weights[i];
        if (r <= 0) return pool[i];
    }
    return pool[pool.length - 1];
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

function randomCategoryId() {
    return CATEGORY_IDS[Math.floor(Math.random() * CATEGORY_IDS.length)];
}

/** Performs a roll, records it in history and returns the roll entry. */
function performRoll(categoryId, count) {
    if (!state.loaded) return null;
    const cards = [];
    for (let i = 0; i < count; i++) {
        const catId = categoryId && categoryId !== 'all' ? categoryId : randomCategoryId();
        const pool = state.pools[catId];
        if (!pool || !pool.length) continue;
        cards.push(pickCard(pool, S.weighted));
    }
    if (!cards.length) return null;

    const entry = { t: Date.now(), cards };
    S.history.unshift(entry);
    if (S.history.length > HISTORY_MAX) S.history.length = HISTORY_MAX;
    persistSettings();
    return entry;
}

function getLastCard() {
    const lastRoll = S.history[0];
    if (!lastRoll || !lastRoll.cards?.length) return null;
    return lastRoll.cards[lastRoll.cards.length - 1];
}

// ---------------------------------------------------------------------------
// Formatting / injection
// ---------------------------------------------------------------------------

function rarityTier(rarity) {
    if (rarity >= 8) return 'legendary';
    if (rarity >= 6) return 'epic';
    if (rarity >= 4) return 'rare';
    if (rarity >= 2) return 'uncommon';
    return 'common';
}

function catLabel(id) {
    const cat = CATEGORIES.find(c => c.id === id);
    return cat ? cat.label : id;
}

function formatCardText(card) {
    const tags = card.tags.length ? ` [${card.tags.join(', ')}]` : '';
    return `[Chaos Gacha | ${catLabel(card.category)} | Rarity ${card.rarity.toFixed(1)}${tags}] ${card.name}: ${card.description}`;
}

function formatRollText(entry) {
    return entry.cards.map(formatCardText).join('\n');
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
    <div class="slash-command-subtitle">Roll cards from Bronzdeck's Chaos Gacha lists</div>
    <div class="slash-command-example">
        <code>/gacha</code> — roll 1 card from a random category
        <br><code>/gacha ability</code> — roll 1 Ability
        <br><code>/gacha ability 3</code> — roll 3 Abilities (max 5)
        <br><code>/gacha count=2 category=item</code> — named arguments
        <br><code>/gacha inject=prompt</code> — roll + inject into AI context
        <br><code>/gacha inject=chat</code> — roll + send to chat
        <br><code>/gacha silent=true</code> — suppress the popup (scripting)
        <br><code>/gacha history</code> — show roll history
        <br><code>/gacha clear</code> — clear roll history and context injection
        <br><code>/gacha last</code> — print the last rolled card (also {{gacha_last}})
        <br><code>/gacha send</code> — send the last roll to the chat
    </div>
</div>`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'count',
                description: 'How many cards to roll (1-5, default 1)',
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
                name: 'inject',
                description: 'After rolling: prompt, chat, or none',
                typeList: [ARGUMENT_TYPE.STRING],
                defaultValue: 'none',
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'silent',
                description: 'Do not show the result popup',
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                defaultValue: 'false',
            }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'Action (roll/history/clear/last/send/help) or category (ability/familiar/item/skill/trait/all)',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
            SlashCommandArgument.fromProps({
                description: 'How many cards to roll (1-5)',
                typeList: [ARGUMENT_TYPE.NUMBER],
                isRequired: false,
            }),
        ],
        callback: gachaCommand,
    }));
}

async function gachaCommand(namedArgs = {}, unnamedArgs = []) {
    const unnamed = (Array.isArray(unnamedArgs) ? unnamedArgs : [unnamedArgs])
        .filter(a => typeof a === 'string' && a.trim())
        .map(a => a.trim());

    let action = 'roll';
    let category = null;
    let count = null;

    for (const arg of unnamed) {
        const lower = arg.toLowerCase();
        if (['roll', 'history', 'clear', 'last', 'send', 'help'].includes(lower)) action = lower;
        else if (lower === 'all' || lower === 'random') category = 'all';
        else if (CATEGORY_IDS.includes(lower)) category = lower;
        else if (/^\d+$/.test(arg)) count = Number.parseInt(arg, 10);
    }

    if (typeof namedArgs.category === 'string' && namedArgs.category.trim()) {
        const c = namedArgs.category.trim().toLowerCase();
        if (c === 'all' || c === 'random' || CATEGORY_IDS.includes(c)) category = c;
    }
    if (namedArgs.count != null) count = Number.parseInt(String(namedArgs.count), 10);
    const silent = String(namedArgs.silent ?? 'false').toLowerCase() === 'true';
    const inject = typeof namedArgs.inject === 'string' && namedArgs.inject.trim()
        ? namedArgs.inject.trim().toLowerCase()
        : null;

    switch (action) {
        case 'help':
            return 'Chaos Gacha — usage: /gacha [roll|history|clear|last|send] [all|ability|familiar|item|skill|trait] [1-5] '
                + '(named args: count=, category=, inject=prompt|chat|none, silent=true). '
                + 'The last rolled card is also available as {{gacha_last}}.';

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
            if (!state.loaded) return 'Chaos Gacha: card lists are still loading, please try again in a moment.';
            const n = clampCount(count ?? Number.parseInt(String(namedArgs.count ?? '1'), 10));
            const catId = category ?? 'all';
            const entry = performRoll(catId, n);
            if (!entry) return 'Chaos Gacha: no cards available for this category.';

            const mode = inject ?? S.autoInject;
            if (mode === 'prompt') injectToContext(entry);
            else if (mode === 'chat') await sendRollToChat(entry);

            state.lastOpts = { category: catId, count: n };
            if (!silent) showRollPopup(entry, state.lastOpts);
            updateStats();
            return formatRollText(entry);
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

function cardHtml(card, idx = 0) {
    const tier = rarityTier(card.rarity);
    const tags = card.tags.length
        ? `<div class="cg-card-tags">${card.tags.map(t => `<span class="cg-tag">${escapeHtml(t)}</span>`).join('')}</div>`
        : '';
    return `
<div class="cg-card cg-t-${tier}" style="animation-delay:${idx * 0.08}s" title="Click to copy" data-copy="${escapeHtml(formatCardText(card))}">
    <div class="cg-card-top">
        <span class="cg-cat">${escapeHtml(catLabel(card.category))}</span>
        <span class="cg-rar">Rarity ${card.rarity.toFixed(1)}</span>
    </div>
    <div class="cg-card-name">${escapeHtml(card.name)}</div>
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
        Gacha lists &copy; <a href="${LISTS_URL}" target="_blank" rel="noopener">Bronzdeck</a> — Chaos Gacha ${LISTS_VERSION}
    </div>
</div>`;
    overlay.style.display = 'flex';

    overlay.querySelectorAll('[data-copy]').forEach(el =>
        el.addEventListener('click', () => copyToClipboard(el.dataset.copy ?? '')));
    overlay.querySelectorAll('[data-close]').forEach(el =>
        el.addEventListener('click', closeOverlay));
    return overlay;
}

function showRollPopup(entry, opts) {
    const overlay = modalShell(`
    <div class="cg-modal-header">
        <span class="cg-modal-title"><i class="fa-solid fa-dice-d20"></i> Chaos Gacha</span>
        <button class="cg-modal-x" data-close title="Close">&times;</button>
    </div>
    <div class="cg-modal-sub">${entry.cards.length} card${entry.cards.length > 1 ? 's' : ''} — ${new Date(entry.t).toLocaleString()}</div>
    <div class="cg-cards">${entry.cards.map((c, i) => cardHtml(c, i)).join('')}</div>
    <div class="cg-modal-actions">
        <button class="cg-btn" data-act="again" title="Roll the same amount again">Roll again</button>
        <button class="cg-btn" data-act="chat" title="Send the results to the chat as a message">Send to chat</button>
        <button class="cg-btn" data-act="prompt" title="Keep the results in the AI context (extension prompt)">Keep in AI context</button>
        <button class="cg-btn cg-btn-ghost" data-close>Close</button>
    </div>`);

    overlay.querySelector('[data-act="again"]').addEventListener('click', () => {
        closeOverlay();
        triggerRoll(opts.category, opts.count);
    });
    overlay.querySelector('[data-act="chat"]').addEventListener('click', () => sendRollToChat(entry));
    overlay.querySelector('[data-act="prompt"]').addEventListener('click', () => injectToContext(entry));
}

function openHistoryPopup() {
    const entries = S.history;
    const body = entries.length
        ? entries.map((entry, ei) => `
    <div class="cg-hentry">
        <div class="cg-hentry-head">
            <span class="cg-htime">${new Date(entry.t).toLocaleString()}</span>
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
        <label class="cg-label">Category and amount</label>
        <div class="cg-row">
            <select id="cg_category" class="text_pole" title="Which category to roll from">
                <option value="all">All (random category per card)</option>
                ${CATEGORIES.map(c => `<option value="${c.id}">${c.label}</option>`).join('')}
            </select>
            <select id="cg_count" class="text_pole" title="Cards per roll (max 5 for balance)">
                ${Array.from({ length: MAX_ROLLS_PER_ROLL }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('')}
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
        <label class="checkbox cg-label" title="Higher-rarity cards are less likely to be rolled">
            <input id="cg_weighted" type="checkbox">
            <span>Rarity-weighted rolls</span>
        </label>
        <div class="cg-links">
            <a id="cg_clear_ctx" title="Remove the gacha injection from the AI context">Remove AI context injection</a>
        </div>
        <div class="cg-stats" id="cg_stats">Loading card lists…</div>
        <div class="cg-credit">
            Gacha lists &copy; <a href="${LISTS_URL}" target="_blank" rel="noopener">Bronzdeck</a> — Chaos Gacha ${LISTS_VERSION}
        </div>
    </div>
</div>`;
    anchor.append(root);

    state.ui.category = root.querySelector('#cg_category');
    state.ui.count = root.querySelector('#cg_count');
    state.ui.autoInject = root.querySelector('#cg_auto_inject');
    state.ui.depth = root.querySelector('#cg_depth');
    state.ui.weighted = root.querySelector('#cg_weighted');

    // Restore persisted settings into the controls
    state.ui.autoInject.value = S.autoInject;
    state.ui.depth.value = String(S.depth);
    state.ui.weighted.checked = !!S.weighted;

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
    state.ui.weighted.addEventListener('change', () => {
        S.weighted = state.ui.weighted.checked;
        persistSettings();
    });

    root.querySelector('#cg_roll').addEventListener('click', () => {
        triggerRoll(state.ui.category.value, Number.parseInt(state.ui.count.value, 10) || 1);
    });
    root.querySelector('#cg_history').addEventListener('click', openHistoryPopup);
    root.querySelector('#cg_clear_ctx').addEventListener('click', (e) => {
        e.preventDefault();
        injectToContext(null);
    });

    updateStats();
}

function triggerRoll(categoryId, count) {
    if (!state.loaded) {
        toast(state.loadError ? 'error' : 'info', state.loadError
            ? 'Chaos Gacha: card lists failed to load. Check the console for details.'
            : 'Chaos Gacha: card lists are still loading, one moment…');
        return;
    }
    const n = clampCount(count);
    const entry = performRoll(categoryId ?? 'all', n);
    if (!entry) {
        toast('error', 'Chaos Gacha: no cards available for this category.');
        return;
    }

    const mode = S.autoInject;
    if (mode === 'prompt') injectToContext(entry);
    else if (mode === 'chat') sendRollToChat(entry);

    state.lastOpts = { category: categoryId ?? 'all', count: n };
    showRollPopup(entry, state.lastOpts);
    updateStats();
}

function updateStats() {
    const el = state.ui.stats ?? document.getElementById('cg_stats');
    if (!el) return;
    if (!state.loaded) {
        el.textContent = state.loadError ? 'Card lists failed to load.' : 'Loading card lists…';
        return;
    }
    const total = Object.values(state.pools).reduce((sum, p) => sum + p.length, 0);
    el.textContent = `${total} cards in ${CATEGORIES.length} categories — ${S.history.length} roll${S.history.length === 1 ? '' : 's'} in history.`;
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

    // Settings
    ctx.extensionSettings[SETTINGS_KEY] = Object.assign({}, SETTINGS_DEFAULTS, ctx.extensionSettings[SETTINGS_KEY] || {});
    if (!Array.isArray(ctx.extensionSettings[SETTINGS_KEY].history)) ctx.extensionSettings[SETTINGS_KEY].history = [];
    S = ctx.extensionSettings[SETTINGS_KEY];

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
