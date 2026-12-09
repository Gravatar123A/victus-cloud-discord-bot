import { AttachmentBuilder } from 'discord.js';
import path from 'node:path';
import fs from 'node:fs';
import { logger } from './logger.js';

/**
 * Victus Cloud public palette (see the UI guidelines). These canvas cards are
 * customer-facing, so they follow the light brand theme: white surfaces on pale
 * lavender, near-black text, brand purple emphasis and a single warm-yellow
 * focal accent. No glass panels, gradient text or heavy glows.
 */
const VC = {
    white: '#FFFFFF',
    lavender: '#F5F1FF',
    ink: '#17131F',
    purple: '#5B2ACB',
    yellow: '#F4C84B',
    border: '#E8E1F2',
    muted: '#68616F',
    faint: '#A79FB3',
    watermark: 'rgba(91, 42, 203, 0.08)',
    shadow: 'rgba(23, 19, 31, 0.08)',
} as const;

export interface LevelCardOptions {
    username: string;
    avatarUrl?: string | null;
    level: number;
    tierName: string;
    tierEmoji: string;
    tierColorHex?: string;
    totalXp: number;
    progress: number;
    cpToNext: number;
    rankedUp?: boolean;
    mode?: 'levelup' | 'profile';
    coins?: number;
    xpReward?: number;
    coinsReward?: number;
}

export interface BattlePassCardOptions {
    guildName: string;
    guildIconUrl?: string | null;
    level: number;
    totalXp: number;
    progressXp?: number;
    neededXp?: number;
    progressPercent?: number;
    rewards?: string[];
    ramUnlocked?: boolean;
    subdomainUnlocked?: boolean;
    mode?: 'levelup' | 'overview';
}

let fontRegistered = false;

function registerCustomFont(GlobalFonts: any) {
    if (fontRegistered || !GlobalFonts) return;
    const candidates = [
        path.resolve(process.cwd(), 'assets', 'fonts', 'GoogleSans.ttf'),
        path.resolve(process.cwd(), 'node_modules', 'musicard', 'Fonts', 'GoogleSans.ttf'),
    ];
    for (const fontPath of candidates) {
        try {
            if (fs.existsSync(fontPath)) {
                GlobalFonts.registerFromPath(fontPath, 'GoogleSans');
                fontRegistered = true;
                logger.debug(`[CardRenderer] Registered GoogleSans font from ${fontPath}`);
                break;
            }
        } catch (e) {
            logger.debug(`[CardRenderer] Failed to register font at ${fontPath}:`, e);
        }
    }
}

function roundRect(ctx: any, x: number, y: number, w: number, h: number, r: number) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
}

// ---------------------------------------------------------------------------
// Shared canvas chrome
// ---------------------------------------------------------------------------

const CARD_WIDTH = 1000;
const CARD_HEIGHT = 430;
const CARD_PAD = 20;
const CARD_RADIUS = 26;
const CARD_INNER_W = CARD_WIDTH - CARD_PAD * 2;
const CARD_INNER_H = CARD_HEIGHT - CARD_PAD * 2;
const CARD_RIGHT = CARD_PAD + CARD_INNER_W;

function fontOf(size: number, bold = true): string {
    return `${bold ? 'bold ' : ''}${size}px GoogleSans, sans-serif`;
}

function clampPercent(value: number): number {
    return Math.max(0, Math.min(100, value));
}

/** Shrinks text to fit `maxW`, then ellipsizes as a last resort. Leaves ctx.font set for the caller. */
function fitText(ctx: any, text: string, maxW: number, size: number, minSize: number, bold = true) {
    let s = size;
    ctx.font = fontOf(s, bold);
    while (ctx.measureText(text).width > maxW && s > minSize) {
        s -= 0.5;
        ctx.font = fontOf(s, bold);
    }
    let out = text;
    if (ctx.measureText(out).width > maxW) {
        while (out.length > 1 && ctx.measureText(`${out}…`).width > maxW) {
            out = out.slice(0, -1);
        }
        out = `${out}…`;
    }
    return { text: out, size: s };
}

/** Pale-lavender canvas that the white card panel sits on. */
function drawCardBackdrop(ctx: any) {
    ctx.fillStyle = VC.lavender;
    ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
}

/** White panel with a hairline border and a soft, restrained shadow. */
function drawCardPanel(ctx: any) {
    ctx.save();
    ctx.shadowColor = VC.shadow;
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 10;
    roundRect(ctx, CARD_PAD, CARD_PAD, CARD_INNER_W, CARD_INNER_H, CARD_RADIUS);
    ctx.fillStyle = VC.white;
    ctx.fill();
    ctx.restore();

    roundRect(ctx, CARD_PAD, CARD_PAD, CARD_INNER_W, CARD_INNER_H, CARD_RADIUS);
    ctx.strokeStyle = VC.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();
}

/** Small label pill with a leading purple dot, drawn from its top-left corner. */
function drawTagPill(ctx: any, x: number, y: number, text: string) {
    ctx.save();
    ctx.font = fontOf(11);
    const w = ctx.measureText(text).width + 34;
    roundRect(ctx, x, y, w, 25, 12.5);
    ctx.fillStyle = VC.lavender;
    ctx.fill();
    ctx.strokeStyle = VC.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(x + 14, y + 12.5, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = VC.purple;
    ctx.fill();
    ctx.restore();

    ctx.font = fontOf(11);
    ctx.fillStyle = VC.purple;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + 24, y + 13);
    ctx.textBaseline = 'alphabetic';
}

/** Bold near-black primary title, auto-fitted to `maxW`. */
function drawCardTitle(ctx: any, x: number, y: number, text: string, maxW: number) {
    const fitted = fitText(ctx, text, maxW, 30, 18);
    ctx.save();
    ctx.font = fontOf(fitted.size);
    ctx.fillStyle = VC.ink;
    ctx.textAlign = 'left';
    ctx.fillText(fitted.text, x, y);
    ctx.restore();
}

/** Muted one-line subtitle. */
function drawCardSubtitle(ctx: any, x: number, y: number, text: string) {
    ctx.font = fontOf(14.5, false);
    ctx.fillStyle = VC.muted;
    ctx.textAlign = 'left';
    ctx.fillText(text, x, y);
}

/** Left / right labelled row sitting above a progress bar. */
function drawProgressLabels(ctx: any, x: number, y: number, w: number, left: string, right: string) {
    ctx.font = fontOf(13);
    ctx.fillStyle = VC.muted;
    ctx.textAlign = 'left';
    ctx.fillText(left, x, y - 10);

    ctx.textAlign = 'right';
    ctx.fillStyle = VC.ink;
    ctx.fillText(right, x + w, y - 10);
    ctx.textAlign = 'left';
}

/** Horizontal progress bar with a flat purple fill and a warm-yellow leading dot. */
function drawProgressBar(ctx: any, x: number, y: number, w: number, h: number, progress: number) {
    roundRect(ctx, x, y, w, h, h / 2);
    ctx.fillStyle = VC.border;
    ctx.fill();

    if (progress <= 0) return;

    const fillW = Math.max(h, (w * progress) / 100);
    ctx.save();
    roundRect(ctx, x, y, fillW, h, h / 2);
    ctx.fillStyle = VC.purple;
    ctx.fill();

    // Sparse warm-yellow focal accent at the leading edge.
    ctx.beginPath();
    ctx.arc(x + fillW - h / 2, y + h / 2, 5, 0, Math.PI * 2);
    ctx.fillStyle = VC.yellow;
    ctx.fill();
    ctx.restore();
}

/** Centred muted footer wordmark. */
function drawCardFooter(ctx: any, text: string) {
    ctx.font = fontOf(12, false);
    ctx.fillStyle = VC.muted;
    ctx.textAlign = 'center';
    ctx.fillText(text, CARD_WIDTH / 2, CARD_HEIGHT - 38);
    ctx.textAlign = 'left';
}

// ---------------------------------------------------------------------------
// Level card components
// ---------------------------------------------------------------------------

const RING_CX = 120;
const RING_CY = 114;
const AVATAR_RADIUS = 54;
const RING_RADIUS = 60;
const LEVEL_CONTENT_X = 212;
const LEVEL_BAR_X = LEVEL_CONTENT_X;
const LEVEL_BAR_Y = 166;
const LEVEL_BAR_H = 20;
const LEVEL_BAR_W = CARD_RIGHT - LEVEL_BAR_X - 22;
const LEVEL_TILE_X = CARD_PAD + 24;
const LEVEL_TILE_Y = 206;
const LEVEL_TILE_H = 154;
const LEVEL_TILE_GAP = 14;
const LEVEL_TILE_W = (CARD_INNER_W - 48 - LEVEL_TILE_GAP * 2) / 3;

/** Oversized, ghosted level number anchoring the header's right side. */
function drawWatermark(ctx: any, text: string, size: number, maxW: number) {
    const fitted = fitText(ctx, text, maxW, size, size * 0.6);
    ctx.save();
    ctx.font = fontOf(fitted.size);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = VC.watermark;
    ctx.fillText(fitted.text, CARD_RIGHT - 42, 142);
    ctx.restore();
}

/** Keeps 3- and 4-digit levels from crowding the header. `base` is the 1-2 digit size. */
function watermarkSizeForLevel(level: number, base = 118): number {
    if (level >= 1000) return Math.round(base * 0.73);
    if (level >= 100) return Math.round(base * 0.86);
    return base;
}

/** Circular XP progress ring, purple on a pale track. */
function drawProgressRing(ctx: any, progress: number) {
    ctx.beginPath();
    ctx.arc(RING_CX, RING_CY, RING_RADIUS, 0, Math.PI * 2);
    ctx.strokeStyle = VC.border;
    ctx.lineWidth = 6;
    ctx.stroke();

    if (progress <= 0) return;

    ctx.save();
    ctx.beginPath();
    if (progress >= 100) {
        // A full sweep from a negative start angle collapses to nothing in Skia,
        // so draw the completed ring as a plain full circle instead.
        ctx.arc(RING_CX, RING_CY, RING_RADIUS, 0, Math.PI * 2);
    } else {
        ctx.arc(RING_CX, RING_CY, RING_RADIUS, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * progress) / 100);
    }
    ctx.strokeStyle = VC.purple;
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();
}

/** Clipped circular avatar, falling back to initials when the image is missing. */
async function drawCircularAvatar(
    ctx: any,
    loadImage: (url: string) => Promise<any>,
    imageUrl: string | null | undefined,
    initials: string,
) {
    let img: any = null;
    if (imageUrl) {
        try {
            img = await loadImage(imageUrl);
        } catch {
            img = null;
        }
    }

    ctx.save();
    ctx.beginPath();
    ctx.arc(RING_CX, RING_CY, AVATAR_RADIUS, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    if (img) {
        ctx.drawImage(img, RING_CX - AVATAR_RADIUS, RING_CY - AVATAR_RADIUS, AVATAR_RADIUS * 2, AVATAR_RADIUS * 2);
    } else {
        const avGrad = ctx.createLinearGradient(
            RING_CX - AVATAR_RADIUS,
            RING_CY - AVATAR_RADIUS,
            RING_CX + AVATAR_RADIUS,
            RING_CY + AVATAR_RADIUS,
        );
        avGrad.addColorStop(0, VC.lavender);
        avGrad.addColorStop(1, VC.white);
        ctx.fillStyle = avGrad;
        ctx.fillRect(RING_CX - AVATAR_RADIUS, RING_CY - AVATAR_RADIUS, AVATAR_RADIUS * 2, AVATAR_RADIUS * 2);
        ctx.fillStyle = VC.purple;
        ctx.font = fontOf(40);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(initials.slice(0, 2).toUpperCase(), RING_CX, RING_CY + 1);
    }
    ctx.restore();

    ctx.beginPath();
    ctx.arc(RING_CX, RING_CY, AVATAR_RADIUS + 0.5, 0, Math.PI * 2);
    ctx.strokeStyle = VC.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
}

/** Warm-yellow level badge seated on the progress ring. */
function drawRingBadge(ctx: any, cy: number, text: string) {
    ctx.font = fontOf(13);
    const h = 26;
    const w = Math.max(70, ctx.measureText(text).width + 28);
    const x = RING_CX - w / 2;
    const y = cy - h / 2;

    ctx.save();
    roundRect(ctx, x, y, w, h, 13);
    ctx.fillStyle = VC.yellow;
    ctx.shadowColor = 'rgba(23, 19, 31, 0.12)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 2;
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = VC.ink;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, RING_CX, y + h / 2 + 0.5);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
}

/**
 * Quiet stat tile: small muted label, large auto-fitting value, muted sub label
 * and a thin purple accent tick. `muted` dims the value to signal a locked /
 * inactive state.
 */
function drawStatTile(ctx: any, x: number, label: string, value: string, sub: string, muted = false) {
    const y = LEVEL_TILE_Y;

    ctx.save();

    roundRect(ctx, x, y, LEVEL_TILE_W, LEVEL_TILE_H, 18);
    ctx.fillStyle = VC.white;
    ctx.fill();
    ctx.strokeStyle = VC.border;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Purple accent tick
    ctx.beginPath();
    ctx.moveTo(x + 24, y + 0.5);
    ctx.lineTo(x + 64, y + 0.5);
    ctx.strokeStyle = VC.purple;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    // Label
    ctx.font = fontOf(11);
    ctx.fillStyle = VC.muted;
    ctx.fillText(label, x + 24, y + 36);

    // Value
    const fitted = fitText(ctx, value, LEVEL_TILE_W - 48, 30, 15);
    ctx.font = fontOf(fitted.size);
    ctx.fillStyle = muted ? VC.faint : VC.ink;
    ctx.fillText(fitted.text, x + 24, y + 88);

    // Sub label
    ctx.font = fontOf(12.5, false);
    ctx.fillStyle = VC.muted;
    ctx.fillText(sub, x + 24, y + 126);

    ctx.restore();
}

/**
 * Generates a clean, light Victus Cloud Level Up or Community Profile card.
 */
export async function generateLevelCardAttachment(opts: LevelCardOptions): Promise<AttachmentBuilder | null> {
    try {
        const { createCanvas, loadImage, GlobalFonts } = await import('@napi-rs/canvas');
        registerCustomFont(GlobalFonts);

        const canvas = createCanvas(CARD_WIDTH, CARD_HEIGHT);
        const ctx = canvas.getContext('2d');

        const isLevelUp = opts.mode !== 'profile';
        const progress = clampPercent(opts.progress);

        drawCardBackdrop(ctx);
        drawCardPanel(ctx);
        drawWatermark(ctx, String(opts.level), watermarkSizeForLevel(opts.level), 320);

        drawProgressRing(ctx, progress);
        await drawCircularAvatar(ctx, loadImage, opts.avatarUrl, opts.username);
        drawRingBadge(ctx, RING_CY + RING_RADIUS + 3, `LVL ${opts.level}`);

        drawTagPill(
            ctx,
            LEVEL_CONTENT_X,
            44,
            isLevelUp ? (opts.rankedUp ? 'RANK PROMOTION' : 'LEVEL UP') : 'COMMUNITY PROFILE',
        );
        drawCardTitle(ctx, LEVEL_CONTENT_X, 104, `@${opts.username}`, 520);
        drawCardSubtitle(
            ctx,
            LEVEL_CONTENT_X,
            128,
            isLevelUp
                ? `Advanced to Level ${opts.level} · rewards deposited`
                : 'Community profile · synced across guilds',
        );

        drawProgressLabels(
            ctx,
            LEVEL_BAR_X,
            LEVEL_BAR_Y,
            LEVEL_BAR_W,
            `TOTAL XP: ${opts.totalXp.toLocaleString()}`,
            `${opts.cpToNext.toLocaleString()} XP TO NEXT LEVEL · ${Math.round(progress)}%`,
        );
        drawProgressBar(ctx, LEVEL_BAR_X, LEVEL_BAR_Y, LEVEL_BAR_W, LEVEL_BAR_H, progress);

        const coinsVal = isLevelUp
            ? `+${opts.coinsReward ?? 100} COINS`
            : `${(opts.coins ?? 0).toLocaleString()} COINS`;
        const xpVal = isLevelUp ? `+${opts.xpReward ?? 200} XP` : '+25 XP / Msg';

        const step = LEVEL_TILE_W + LEVEL_TILE_GAP;
        drawStatTile(ctx, LEVEL_TILE_X, 'RANK STATUS', opts.tierName, 'Tier progress tracked');
        drawStatTile(
            ctx,
            LEVEL_TILE_X + step,
            isLevelUp ? 'LEVEL REWARD' : 'WALLET BALANCE',
            coinsVal,
            'Free 24/7 server credit',
        );
        drawStatTile(
            ctx,
            LEVEL_TILE_X + step * 2,
            isLevelUp ? 'BONUS XP' : 'CHAT MULTIPLIER',
            xpVal,
            'Auto-applied rewards',
        );

        drawCardFooter(ctx, 'VICTUS CLOUD  ·  Next-Gen Game & Cloud Server Hosting  ·  victuscloud.com');

        const buffer = await canvas.encode('png');
        const filename = isLevelUp ? 'level_up_card.png' : 'level_card.png';
        return new AttachmentBuilder(buffer, { name: filename });
    } catch (err) {
        logger.debug('[CardRenderer] Level card rendering error:', err);
        return null;
    }
}

// ---------------------------------------------------------------------------
// Battle Pass card components
//
// Cinematic hero composition, deliberately different from the level card:
// full-bleed pale-lavender scene, a large framed crest, editorial type, one
// prominent XP bar and a slim reward strip rather than stat tiles.
// ---------------------------------------------------------------------------

const BP_PAD = 44;
const BP_CREST_X = 48;
const BP_CREST_Y = 92;
const BP_CREST_SIZE = 168;
const BP_CREST_RADIUS = 26;
const BP_CREST_FRAME = 8;
const BP_CONTENT_X = BP_CREST_X + BP_CREST_SIZE + 42;
const BP_RIGHT = CARD_WIDTH - BP_PAD;
const BP_COL_W = BP_RIGHT - BP_CONTENT_X;
const BP_BAR_Y = 236;
const BP_BAR_H = 22;
const BP_STRIP_X = 44;
const BP_STRIP_Y = 296;
const BP_STRIP_W = CARD_WIDTH - BP_STRIP_X * 2;
const BP_STRIP_H = 86;

interface BattlePassMilestone {
    level: number;
    perk: string;
    unlocked: boolean;
    next: boolean;
}

/** Full-bleed pale-lavender scene with a soft light pool behind the crest. */
function drawBattlePassBackdrop(ctx: any) {
    ctx.fillStyle = VC.lavender;
    ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

    const cx = BP_CREST_X + BP_CREST_SIZE / 2;
    const cy = BP_CREST_Y + BP_CREST_SIZE / 2;
    const glow = ctx.createRadialGradient(cx, cy, 10, cx, cy, 340);
    glow.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
    glow.addColorStop(0.55, 'rgba(255, 255, 255, 0.35)');
    glow.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
}

/** Large hero crest: a white frame holding the guild icon or a purple monogram. */
async function drawBattlePassCrest(
    ctx: any,
    loadImage: (url: string) => Promise<any>,
    imageUrl: string | null | undefined,
    initials: string,
) {
    let img: any = null;
    if (imageUrl) {
        try {
            img = await loadImage(imageUrl);
        } catch {
            img = null;
        }
    }

    const fx = BP_CREST_X - BP_CREST_FRAME;
    const fy = BP_CREST_Y - BP_CREST_FRAME;
    const fs = BP_CREST_SIZE + BP_CREST_FRAME * 2;

    ctx.save();
    ctx.shadowColor = 'rgba(23, 19, 31, 0.10)';
    ctx.shadowBlur = 26;
    ctx.shadowOffsetY = 12;
    roundRect(ctx, fx, fy, fs, fs, BP_CREST_RADIUS + 2);
    ctx.fillStyle = VC.white;
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundRect(ctx, BP_CREST_X, BP_CREST_Y, BP_CREST_SIZE, BP_CREST_SIZE, BP_CREST_RADIUS);
    ctx.clip();
    if (img) {
        ctx.drawImage(img, BP_CREST_X, BP_CREST_Y, BP_CREST_SIZE, BP_CREST_SIZE);
    } else {
        const grad = ctx.createLinearGradient(BP_CREST_X, BP_CREST_Y, BP_CREST_X + BP_CREST_SIZE, BP_CREST_Y + BP_CREST_SIZE);
        grad.addColorStop(0, VC.lavender);
        grad.addColorStop(1, VC.white);
        ctx.fillStyle = grad;
        ctx.fillRect(BP_CREST_X, BP_CREST_Y, BP_CREST_SIZE, BP_CREST_SIZE);
        ctx.fillStyle = VC.purple;
        ctx.font = fontOf(56);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(initials.slice(0, 2).toUpperCase(), BP_CREST_X + BP_CREST_SIZE / 2, BP_CREST_Y + BP_CREST_SIZE / 2 + 1);
    }
    ctx.restore();

    roundRect(ctx, fx, fy, fs, fs, BP_CREST_RADIUS + 2);
    ctx.strokeStyle = VC.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
}

/** Warm-yellow level badge seated over the crest. */
function drawLevelBadge(ctx: any, cx: number, cy: number, text: string) {
    ctx.font = fontOf(15);
    const h = 32;
    const w = Math.max(96, ctx.measureText(text).width + 34);
    const x = cx - w / 2;
    const y = cy - h / 2;

    ctx.save();
    roundRect(ctx, x, y, w, h, h / 2);
    ctx.fillStyle = VC.yellow;
    ctx.shadowColor = 'rgba(23, 19, 31, 0.14)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = VC.ink;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, y + h / 2 + 1);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
}

/**
 * Slim reward strip: one row of reward gates across the bottom. The upcoming
 * reward gets a warm-yellow focal cell; unlocked perks read purple, locked ones
 * sit muted.
 */
function drawRewardStrip(ctx: any, milestones: BattlePassMilestone[]) {
    const colW = BP_STRIP_W / milestones.length;

    ctx.save();
    ctx.shadowColor = 'rgba(23, 19, 31, 0.06)';
    ctx.shadowBlur = 20;
    ctx.shadowOffsetY = 8;
    roundRect(ctx, BP_STRIP_X, BP_STRIP_Y, BP_STRIP_W, BP_STRIP_H, 20);
    ctx.fillStyle = VC.white;
    ctx.fill();
    ctx.restore();

    milestones.forEach((m, i) => {
        const cx0 = BP_STRIP_X + colW * i;

        if (m.next) {
            roundRect(ctx, cx0 + 7, BP_STRIP_Y + 7, colW - 14, BP_STRIP_H - 14, 14);
            ctx.fillStyle = '#FFF6DD';
            ctx.fill();
            ctx.strokeStyle = VC.yellow;
            ctx.lineWidth = 1.5;
            ctx.stroke();
        }

        if (i > 0) {
            ctx.beginPath();
            ctx.moveTo(cx0, BP_STRIP_Y + 18);
            ctx.lineTo(cx0, BP_STRIP_Y + BP_STRIP_H - 18);
            ctx.strokeStyle = VC.border;
            ctx.lineWidth = 1;
            ctx.stroke();
        }

        const tx = cx0 + 26;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';

        const status = m.next ? 'NEXT UP' : m.unlocked ? 'UNLOCKED' : 'LOCKED';
        ctx.font = fontOf(12.5);
        ctx.fillStyle = m.next ? VC.ink : m.unlocked ? VC.purple : VC.muted;
        ctx.fillText(`LEVEL ${m.level}  ·  ${status}`, tx, BP_STRIP_Y + 32);

        const fitted = fitText(ctx, m.perk, colW - 52, 25, 15);
        ctx.font = fontOf(fitted.size);
        ctx.fillStyle = m.unlocked || m.next ? VC.ink : VC.muted;
        ctx.fillText(fitted.text, tx, BP_STRIP_Y + 66);
    });

    roundRect(ctx, BP_STRIP_X, BP_STRIP_Y, BP_STRIP_W, BP_STRIP_H, 20);
    ctx.strokeStyle = VC.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();
}

/**
 * Generates a clean, light Victus Cloud Server Battle Pass card.
 */
export async function generateBattlePassCardAttachment(opts: BattlePassCardOptions): Promise<AttachmentBuilder | null> {
    try {
        const { createCanvas, loadImage, GlobalFonts } = await import('@napi-rs/canvas');
        registerCustomFont(GlobalFonts);

        const canvas = createCanvas(CARD_WIDTH, CARD_HEIGHT);
        const ctx = canvas.getContext('2d');

        const nextLvlXp = opts.neededXp ?? 500 * Math.pow(opts.level, 2);
        const prevLvlXp = 500 * Math.pow(Math.max(1, opts.level - 1), 2);
        const progXp = opts.progressXp ?? Math.max(0, opts.totalXp - prevLvlXp);
        const diffXp = Math.max(1, nextLvlXp - prevLvlXp);
        const progress = clampPercent(opts.progressPercent ?? Math.round((progXp / diffXp) * 100));

        drawBattlePassBackdrop(ctx);

        await drawBattlePassCrest(ctx, loadImage, opts.guildIconUrl, opts.guildName);
        drawLevelBadge(ctx, BP_CREST_X + BP_CREST_SIZE / 2, BP_CREST_Y + BP_CREST_SIZE, `LEVEL ${opts.level}`);

        drawTagPill(
            ctx,
            BP_CONTENT_X,
            58,
            opts.mode === 'levelup' ? 'BATTLE PASS LEVEL UP' : 'SERVER BATTLE PASS',
        );
        drawCardTitle(ctx, BP_CONTENT_X, 146, opts.guildName, BP_COL_W);
        drawCardSubtitle(ctx, BP_CONTENT_X, 182, 'Community XP from chat, mining & invites');

        drawProgressLabels(
            ctx,
            BP_CONTENT_X,
            BP_BAR_Y,
            BP_COL_W,
            `TOTAL SERVER XP: ${opts.totalXp.toLocaleString()}`,
            `${Math.max(0, diffXp - progXp).toLocaleString()} XP TO LEVEL ${opts.level + 1} · ${Math.round(progress)}%`,
        );
        drawProgressBar(ctx, BP_CONTENT_X, BP_BAR_Y, BP_COL_W, BP_BAR_H, progress);

        // Coin milestones: 500 coins at level 5, then +500 every 5 levels
        // (L5 = 500, L10 = 1,000, L15 = 1,500, ...). The strip rolls forward,
        // showing the next three tiers from the guild's current level.
        const tierStep = 5;
        const firstTier = (Math.floor(opts.level / tierStep) + 1) * tierStep;
        const milestones: BattlePassMilestone[] = [0, 1, 2].map((i) => {
            const tier = firstTier + i * tierStep;
            const coins = (tier / tierStep) * 500;
            return {
                level: tier,
                perk: `${coins.toLocaleString()} COINS`,
                unlocked: opts.level >= tier,
                next: i === 0,
            };
        });

        drawRewardStrip(ctx, milestones);

        drawCardFooter(ctx, 'Victus Cloud  ·  Community battle pass rewards  ·  victuscloud.com');

        const buffer = await canvas.encode('png');
        return new AttachmentBuilder(buffer, { name: 'battle_pass_card.png' });
    } catch (err) {
        logger.debug('[CardRenderer] Battle Pass card rendering error:', err);
        return null;
    }
}
