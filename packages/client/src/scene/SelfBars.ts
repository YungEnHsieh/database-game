import { Container, Graphics, Text } from 'pixi.js';
import { PLAYER_MAX_HP, RAGE_MAX, type PlayerState } from '@typewizard/shared';
import { COLORS, FONT_GAME, SIZES } from '../theme.js';
import { RageClock, barsHeight, drawBars } from './bars.js';

const GHOST_HOLD_MS = 400;

/**
 * My HP and rage in typing-game's bar style (a dark frame, a solid HP bar with the lost HP
 * trailing in yellow, a gold rage bar under it that pulses when full), hanging under my island's
 * name plate. They glide to the new island after a teleport.
 */
export class SelfBars extends Container {
  private readonly barsG = new Graphics();
  private readonly hpNum = new Text({
    text: '',
    style: { fontFamily: FONT_GAME, fontWeight: '700', fontSize: 13, fill: COLORS.text, stroke: { color: COLORS.textStroke, width: 3, join: 'round' } },
  });
  private barsKey = '';
  /** v2.30.3: when the rage bar filled (its flare, then the ready look). */
  private readonly rageClock = new RageClock();
  private ghostHp = PLAYER_MAX_HP;
  private lastHp = PLAYER_MAX_HP;
  private ghostHold = 0;
  private placed = false;

  constructor() {
    super();
    this.hpNum.anchor.set(0, 0.5);
    this.hpNum.position.set(SIZES.selfBarW / 2 + 6, SIZES.selfBarH / 2);
    this.addChild(this.barsG, this.hpNum);
  }

  /** Height of the bars in world units (for stacking the flipped capsule below them). */
  get worldHeight(): number {
    return (barsHeight(SIZES.selfBarH, SIZES.selfRageH) + 2) * this.scale.y;
  }

  /** Forget the previous position (new match / respawn) so the bars do not glide in from afar. */
  snap(): void {
    this.placed = false;
    this.ghostHp = this.lastHp = PLAYER_MAX_HP;
  }

  update(p: PlayerState, x: number, y: number, now: number, dt: number): void {
    if (!this.placed) {
      this.position.set(x, y);
      this.placed = true;
    } else {
      const k = Math.min(1, dt / 70);
      this.x += (x - this.x) * k;
      this.y += (y - this.y) * k;
    }

    if (p.hp < this.lastHp) {
      this.ghostHp = Math.max(this.ghostHp, this.lastHp);
      this.ghostHold = GHOST_HOLD_MS;
    }
    this.lastHp = p.hp;
    if (this.ghostHold > 0) this.ghostHold = Math.max(0, this.ghostHold - dt);
    else if (this.ghostHp > p.hp) this.ghostHp = Math.max(p.hp, this.ghostHp - dt * 0.12);
    if (this.ghostHp < p.hp) this.ghostHp = p.hp;

    // v2.16: the cap grows with the level (old servers send no hpMax).
    const hpMax = p.hpMax ?? PLAYER_MAX_HP;
    const full = p.rage >= RAGE_MAX;
    // docs/SPEC-tutorial-headline.md §24: the full bar's flare and breathing run on the wall clock, so they keep going
    // while the tutorial's game clock is stopped (it stops the moment the bar fills)
    const wall = performance.now();
    const fullFor = this.rageClock.update(full, wall);
    const key = `${p.weapon}|${p.hp}|${Math.round(this.ghostHp)}|${Math.round(p.rage * 2)}|${full ? Math.floor(wall / 40) : 0}`;
    // Hidden (GameScene keeps it only for the geometry the hints hang from): nothing to draw.
    if (this.visible && key !== this.barsKey) {
      this.barsKey = key;
      drawBars(this.barsG, { w: SIZES.selfBarW, hpH: SIZES.selfBarH, rageH: SIZES.selfRageH, hp: p.hp, trail: this.ghostHp, hpMax, rage: p.rage, rageMax: RAGE_MAX, color: COLORS.self, now: wall, fullFor });
      this.hpNum.text = String(p.hp);
    }
  }
}
