import { PAPER } from "./types";
import { clamp01, drawHeading, lerp, sstep, type Cam, type Heading } from "./engine";

/*
 * Christmas snow for the home stage. Snow is the colour of the paper, so it
 * only shows where it crosses ink: it falls through the strokes of a title,
 * settles in them and in the end buries the word. Wiping the blank page
 * uncovers the other word, and the snow starts on that one.
 *
 * Settled snow is a height per "run", a run being one vertical stretch of ink
 * in one narrow column of the title. Everything about a title is kept in its
 * own local pixels, so scrolling, diving and a moving address bar leave it be.
 */

const BURY_SECONDS = 60;
const REPOSE = 0.3;       // steepest slope snow keeps, rise over run
const MARGIN = 2;         // drawn past the ink so no antialiased outline is left
const REACH = 16;         // the same above and below, where an edge is steep and a column sees little of it
const REVEAL = 0.62;      // how much of the hidden word has to be wiped free
const GUST_AFTER = 4.5;   // seconds of nobody wiping before the wind does it
const PAD = 6;

/** 24 to 26 December, by the visitor's own clock. */
export const isSnowSeason = (d = new Date()) => d.getMonth() === 11 && d.getDate() >= 24 && d.getDate() <= 26;

type Flake = { x: number; y: number; r: number; v: number; p: number; near: number };
type Puff = { x: number; y: number; vx: number; vy: number; r: number; life: number };
type Point = { x: number; y: number };

const IDENTITY: Cam = { z: 1, T: [0, 0], T2: [0, 0] };

/** The title as a mask, one byte per local pixel. */
function rasterise(h: Heading) {
    const w = Math.max(1, Math.ceil(h.width)), ht = Math.max(1, Math.ceil(h.height));
    const cv = document.createElement("canvas");
    cv.width = w; cv.height = ht;
    const x = cv.getContext("2d", { willReadFrequently: true })!;
    drawHeading(x, h, 0, 0, IDENTITY, 1, "#000");
    const a = x.getImageData(0, 0, w, ht).data;
    // low enough to count the antialiased rim, which has to be covered too
    return { w, h: ht, ink: (px: number, py: number) => px < w && a[(py * w + px) * 4 + 3] > 24 };
}

class Drift {
    private col: number;      // column width, local px
    private x: number[] = [];
    private top: number[] = [];
    private bot: number[] = [];
    private rate: number[] = [];
    private up: number[] = [];      // how far snow may be drawn past the top and the bottom without touching other ink
    private down: number[] = [];
    private left: number[][] = [];
    private right: number[][] = [];
    private links: [number, number][] = [];
    private h: Float32Array;
    private area = 0;
    /** 0 to 1, how much of the ink is covered. */
    fill = 0;

    constructor(heading: Heading, seed: number, seconds: number) {
        const m = rasterise(heading);
        let before: number[] = [], longest = 1;
        const col = this.col = m.w < 700 ? 1 : 2;
        for (let px = 0; px < m.w; px += col) {
            const cx = px + col / 2, now: number[] = [];
            const ink = (y: number) => m.ink(px, y) || (col > 1 && m.ink(px + 1, y));
            for (let y = 0; y < m.h; y++) {
                if (!ink(y)) continue;
                const t = y;
                while (y < m.h && ink(y)) y++;
                const i = this.x.length;
                this.x.push(cx); this.top.push(t); this.bot.push(y);
                this.left.push([]); this.right.push([]);
                now.push(i);
                longest = Math.max(longest, y - t);
                for (const j of before) {
                    if (this.top[j] < y && this.bot[j] > t) { this.links.push([j, i]); this.left[i].push(j); this.right[j].push(i); }
                }
            }
            now.forEach((i, k) => {
                const gap = (a: number | undefined, b: number | undefined) => (a === undefined || b === undefined ? REACH : Math.min(REACH, (b - a) / 3));
                this.up.push(gap(this.bot[now[k - 1]], this.top[i]));
                this.down.push(gap(this.bot[i], this.top[now[k + 1]]));
            });
            before = now;
        }
        this.x.forEach((x, i) => {
            const len = this.bot[i] - this.top[i];
            this.area += len;
            // long stems get more snow than thin bars, though not in proportion, so the bars go first
            const gusty = 1 + 0.28 * Math.sin(x * 0.021 + seed) + 0.16 * Math.sin(x * 0.057 + seed * 2.3);
            this.rate.push((len * gusty) / (seconds * (0.4 + 0.5 * (len / longest))));
        });
        this.h = new Float32Array(this.x.length);
    }

    private surface(i: number) { return this.bot[i] - this.h[i]; }

    /** Fill to the same share everywhere, for a title that changed size. */
    level(share: number) {
        for (let i = 0; i < this.h.length; i++) this.h[i] = (this.bot[i] - this.top[i]) * share;
        this.fill = share;
    }

    step(dt: number) {
        const { h, top, bot } = this;
        // the last pockets fill quickly, so the word does not linger as crumbs
        const hurry = this.fill > 0.94 ? 5 : 1;
        for (let i = 0; i < h.length; i++) h[i] = Math.min(bot[i] - top[i], h[i] + this.rate[i] * dt * hurry);
        for (let k = 0; k < 6; k++) this.slump();
        let s = 0;
        for (let i = 0; i < h.length; i++) s += h[i];
        this.fill = this.area ? s / this.area : 1;
    }

    private slump() {
        const { h, top, bot } = this, keep = REPOSE * this.col;
        for (const [a, b] of this.links) {
            const d = this.surface(b) - this.surface(a);
            const [from, to] = d > 0 ? [a, b] : [b, a];
            const over = Math.abs(d) - keep;
            if (over <= 0) continue;
            const move = Math.min(over * 0.25, h[from], bot[to] - top[to] - h[to]);
            if (move > 0) { h[from] -= move; h[to] += move; }
        }
    }

    /** Scoop out what a round brush touches, with whatever rested on top of it. Returns how much came off. */
    wipe(x: number, y: number, r: number) {
        let off = 0;
        for (let i = 0; i < this.h.length; i++) {
            const dx = this.x[i] - x;
            if (dx < -r || dx > r) continue;
            const half = Math.sqrt(r * r - dx * dx);
            const s = this.surface(i), to = Math.min(this.bot[i], y + half);
            if (y - half > this.bot[i] || y + half < this.top[i] || s >= to) continue;
            off += to - s;
            this.h[i] = this.bot[i] - to;
        }
        return off;
    }

    /** `keep` below 1 is snow being shaken off. */
    draw(ctx: CanvasRenderingContext2D, keep: number) {
        const { h, top, bot } = this;
        const y0 = (i: number) => {
            const len = bot[i] - top[i], v = h[i] * keep;
            return v >= len - 0.6 ? top[i] - this.up[i] : bot[i] - v;
        };
        // a neighbour's height, when it is the same drift and not a shelf above or below
        const toward = (own: number, side: number[], f: (i: number) => number) => {
            let best = own, d = 14;
            for (const j of side) { const v = f(j), e = Math.abs(v - own); if (e < d) { d = e; best = v; } }
            return (own + best) / 2;
        };
        const floor = (i: number) => bot[i] + this.down[i];
        ctx.beginPath();
        for (let i = 0; i < h.length; i++) {
            if (h[i] * keep < 0.3) continue;
            const s = y0(i), L = this.left[i], R = this.right[i], x = this.x[i], w = this.col / 2 + 0.15;
            const f = floor(i), full = s < top[i];
            const bl = Math.max(f, toward(f, L, floor)), br = Math.max(f, toward(f, R, floor));
            ctx.moveTo(x - w, full ? s : toward(s, L, y0));
            ctx.lineTo(x + w, full ? s : toward(s, R, y0));
            ctx.lineTo(x + w, br);
            ctx.lineTo(x - w, bl);
            ctx.closePath();
            // under the surface it reaches a little sideways, over the rim of an upright edge
            const under = full ? s : s + 3;
            if (under < Math.min(bl, br)) {
                ctx.moveTo(x - w - MARGIN, under);
                ctx.lineTo(x + w + MARGIN, under);
                ctx.lineTo(x + w + MARGIN, br);
                ctx.lineTo(x - w - MARGIN, bl);
                ctx.closePath();
            }
        }
        ctx.fillStyle = PAPER;
        ctx.fill();
    }
}

/** A blanket over a whole title, with holes where it has been wiped. */
class Blanket {
    private cv = document.createElement("canvas");
    private ctx: CanvasRenderingContext2D;
    private cells: Point[] = [];
    private total: number;
    readonly w: number;
    readonly h: number;
    readonly em: number;

    constructor(heading: Heading, private dpr: number) {
        const m = rasterise(heading);
        this.w = m.w; this.h = m.h; this.em = heading.s * 1000;
        this.cv.width = Math.ceil((m.w + 2 * PAD) * dpr);
        this.cv.height = Math.ceil((m.h + 2 * PAD) * dpr);
        this.ctx = this.cv.getContext("2d")!;
        this.ctx.fillStyle = PAPER;
        this.ctx.fillRect(0, 0, this.cv.width, this.cv.height);
        this.ctx.setTransform(dpr, 0, 0, dpr, PAD * dpr, PAD * dpr);
        this.ctx.globalCompositeOperation = "destination-out";
        const step = Math.max(4, Math.round(m.h / 40));
        for (let y = step >> 1; y < m.h; y += step) for (let x = step >> 1; x < m.w; x += step) if (m.ink(x, y)) this.cells.push({ x, y });
        this.total = Math.max(1, this.cells.length);
    }

    get cleared() { return 1 - this.cells.length / this.total; }

    wipe(x: number, y: number, r: number) {
        const c = this.ctx;
        c.beginPath();
        c.arc(x, y, r, 0, 7);
        // crumbs along the rim, so the edge reads as snow and not as an eraser
        for (let k = 0; k < 5; k++) {
            const a = Math.random() * 6.283, d = r * (0.92 + Math.random() * 0.2), q = r * (0.06 + Math.random() * 0.13);
            const px = x + Math.cos(a) * d, py = y + Math.sin(a) * d;
            c.moveTo(px + q, py);
            c.arc(px, py, q, 0, 7);
        }
        c.fill();
        const n = this.cells.length;
        this.cells = this.cells.filter((p) => (p.x - x) ** 2 + (p.y - y) ** 2 > r * r);
        return n - this.cells.length;
    }

    /** A place still covered, for the wind to aim at. */
    covered(): Point | null { return this.cells.length ? this.cells[Math.floor(Math.random() * this.cells.length)] : null; }

    draw(ctx: CanvasRenderingContext2D, drop: number) {
        ctx.drawImage(this.cv, -PAD, -PAD + drop, this.cv.width / this.dpr, this.cv.height / this.dpr);
    }
}

export type SnowView = { cam: Cam; dpr: number; ox: number; oy: number };

export class Snow {
    private flakes: Flake[] = [];
    private puffs: Puff[] = [];
    private W = 0;
    private H = 0;
    private dpr = 1;
    private words: Heading[] = [];
    private at = 0;
    private drift: Drift | null = null;
    private blanket: Blanket | null = null;
    private slide = -1;       // seconds since the rest of the blanket let go, or -1
    private idle = 0;
    private gust: { a: Point; b: Point; t: number } | null = null;
    private last: Point | null = null;
    private t = 0;
    private zoom = 0;
    private screen = 0;

    /** `still` is snow that has fallen already and does not move. */
    constructor(private still = false, private speed = 1) { }

    /** Which of the two words the title shows now. */
    get word() { return this.at; }

    resize(words: Heading[], W: number, H: number, dpr: number, fromAbove: boolean) {
        const old = this.words[this.at], now = words[this.at];
        const same = !!old && Math.abs(old.width - now.width) < 0.5 && Math.abs(old.height - now.height) < 0.5 && this.dpr === dpr;
        const first = !old;
        this.words = words;
        if (!this.still) {
            const n = Math.round(Math.min(460, Math.max(130, (W * H) / 3000)));
            const kx = this.W ? W / this.W : 1, ky = this.H ? H / this.H : 1;
            this.flakes.length = Math.min(this.flakes.length, n);
            for (const f of this.flakes) { f.x *= kx; f.y *= ky; }
            while (this.flakes.length < n) {
                const near = Math.pow(Math.random(), 1.7);
                this.flakes.push({ x: Math.random() * W, y: Math.random() * H - (first && fromAbove ? H : 0), r: lerp(0.9, 3.4, near), v: lerp(34, 92, near), p: Math.random() * 6.283, near });
            }
        }
        this.W = W; this.H = H; this.dpr = dpr;
        if (same) return;
        if (this.blanket) { this.blanket = new Blanket(now, dpr); this.slide = -1; this.gust = null; return; }
        const share = this.drift?.fill ?? 0;
        this.drift = this.fresh();
        if (this.still) for (let i = 0; i < 11 * 20; i++) this.drift.step(1 / 20);
        else if (share) this.drift.level(share);
    }

    /** `settle` while the title stands still and in full view; `logz` is the camera's zoom, for flying through the snow. */
    step(dt: number, settle: boolean, logz: number, screen: number) {
        if (this.still) return;
        this.t += dt;
        this.fly(dt, logz, screen);
        for (const p of this.puffs) { p.life -= dt; p.vy += 420 * dt; p.x += p.vx * dt; p.y += p.vy * dt; }
        this.puffs = this.puffs.filter((p) => p.life > 0);
        if (!settle) { this.last = null; return; }

        const n = Math.max(1, Math.round(this.speed));
        if (this.drift) {
            for (let k = 0; k < n && this.drift.fill < 0.997; k++) this.drift.step((dt * this.speed) / n);
            if (this.drift.fill >= 0.997) this.bury();
        } else if (this.blanket) this.uncover(dt);
    }

    private fly(dt: number, logz: number, screen: number) {
        const { W, H } = this, m = 12;
        // the zoom starts over with each screen
        const dl = screen === this.screen ? Math.max(-0.4, Math.min(0.4, logz - this.zoom)) : 0;
        this.zoom = logz; this.screen = screen;
        const wind = 9 * Math.sin(this.t * 0.17) + 5 * Math.sin(this.t * 0.41);
        for (const f of this.flakes) {
            f.y += f.v * dt;
            f.x += (wind * (0.4 + f.near) + Math.sin(f.p + this.t * (0.6 + f.near)) * 13) * dt;
            if (dl) {
                const g = Math.exp(dl * lerp(0.15, 0.5, f.near));
                f.x = W / 2 + (f.x - W / 2) * g;
                f.y = H / 2 + (f.y - H / 2) * g;
                // flying out leaves the edges empty and flying in empties the middle
                if (g < 1 ? Math.random() > g * g : f.x < -m || f.x > W + m || f.y < -m || f.y > H + m) { f.x = Math.random() * W; f.y = Math.random() * H; }
            }
            if (f.y > H + m) { f.y = -m; f.x = Math.random() * W; }
            if (f.x < -m) f.x = W + m; else if (f.x > W + m) f.x = -m;
        }
    }

    /** The hidden word is what people came for, and its strokes are thinner: it takes twice as long to go. */
    private fresh() { return new Drift(this.words[this.at], 1.7 + this.at * 2.1, BURY_SECONDS * (this.at ? 2 : 1)); }

    private bury() {
        this.at = (this.at + 1) % this.words.length;
        this.drift = null;
        this.blanket = new Blanket(this.words[this.at], this.dpr);
        this.slide = -1;
        this.idle = 0;
        this.gust = null;
        this.last = null;
    }

    private uncover(dt: number) {
        const b = this.blanket!;
        if (this.slide >= 0) {
            this.slide += dt;
            if (this.slide > 1.1) { this.blanket = null; this.slide = -1; this.drift = this.fresh(); }
            return;
        }
        if (b.cleared > REVEAL) { this.slide = 0; this.gust = null; return; }
        this.idle += dt;
        if (!this.gust && this.idle > GUST_AFTER) {
            const c = b.covered();
            if (c) {
                const w = Math.max(b.em * 0.42, 60);
                this.gust = { a: { x: c.x - w, y: c.y + w * 0.35 }, b: { x: c.x + w, y: c.y - w * 0.35 }, t: 0 };
            }
        }
        if (this.gust) {
            const g = this.gust, u0 = g.t;
            g.t = Math.min(1, g.t + dt / 0.7);
            const at = (u: number) => ({ x: lerp(g.a.x, g.b.x, u), y: lerp(g.a.y, g.b.y, u) + Math.sin(u * 6.283) * b.em * 0.05 });
            this.sweep(at(u0), at(g.t), Math.max(b.em * 0.075, 17));
            if (g.t >= 1) { this.gust = null; this.idle = GUST_AFTER - 2.2; }
        }
    }

    /** The pointer went by, in the title's local pixels. */
    brush(x: number, y: number, touch: boolean) {
        if (this.still || this.slide >= 0) return;
        const h = this.words[this.at];
        if (!h) return;
        const p = { x, y }, em = h.s * 1000;
        const r = this.drift ? Math.max(em * 0.085, 12) : Math.max(em * 0.16, touch ? 20 : 30);
        this.sweep(this.last ?? p, p, r);
        this.last = p;
        this.idle = 0;
        this.gust = null;
    }

    lift() { this.last = null; }

    private sweep(a: Point, b: Point, r: number) {
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), n = Math.max(1, Math.ceil(d / (r * 0.35)));
        let off = 0;
        for (let k = 1; k <= n; k++) {
            const x = a.x + (dx * k) / n, y = a.y + (dy * k) / n;
            off += this.drift ? this.drift.wipe(x, y, r) / (r * r) : (this.blanket?.wipe(x, y, r) ?? 0);
        }
        if (off <= 0) return;
        const ux = d ? dx / d : 0, uy = d ? dy / d : 0;
        for (let k = Math.min(9, 2 + Math.round(off * 2)); k > 0 && this.puffs.length < 160; k--) {
            const v = 60 + Math.random() * 190;
            this.puffs.push({
                x: b.x + (Math.random() - 0.5) * r * 1.6, y: b.y + (Math.random() - 0.5) * r * 1.6,
                vx: ux * v + (Math.random() - 0.5) * 130, vy: uy * v - 60 - Math.random() * 120,
                r: 1 + Math.random() * 3, life: 0.5 + Math.random() * 0.7,
            });
        }
    }

    /** What lies on the title. `shed` runs from 0 to 1 as the camera starts to dive and shakes it off. */
    drawSettled(ctx: CanvasRenderingContext2D, v: SnowView, shed: number) {
        const { cam, dpr } = v;
        if (shed >= 1) return;
        ctx.save();
        ctx.setTransform(dpr * cam.z, 0, 0, dpr * cam.z, dpr * (cam.T2[0] + (v.ox - cam.T[0]) * cam.z), dpr * (cam.T2[1] + (v.oy - cam.T[1]) * cam.z));
        if (this.drift) this.drift.draw(ctx, 1 - sstep(0, 1, shed));
        if (this.blanket) {
            const u = Math.max(shed, this.slide < 0 ? 0 : clamp01(this.slide / 1.1));
            this.blanket.draw(ctx, u * u * (this.blanket.h + 2 * PAD));
        }
        ctx.fillStyle = PAPER;
        ctx.beginPath();
        for (const p of this.puffs) { const r = p.r * clamp01(p.life * 3); ctx.moveTo(p.x + r, p.y); ctx.arc(p.x, p.y, r, 0, 7); }
        ctx.fill();
        ctx.restore();
    }

    /** What is in the air, in screen pixels. `share` thins it out behind text. */
    drawFalling(ctx: CanvasRenderingContext2D, dpr: number, share: number) {
        const n = Math.round(this.flakes.length * share);
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = PAPER;
        ctx.beginPath();
        for (let i = 0; i < n; i++) { const f = this.flakes[i]; ctx.moveTo(f.x + f.r, f.y); ctx.arc(f.x, f.y, f.r, 0, 7); }
        ctx.fill();
        ctx.restore();
    }
}
