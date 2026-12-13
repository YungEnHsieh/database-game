import { cn } from 'cn';
import { useLoadout } from '../account/loadout.js';
import { avatarSrc, shownAvatar } from '../avatars.js';
import { FRAME_REACH_MAX, frameArt } from '../frames.js';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';

const DISC = 'block overflow-hidden rounded-full bg-[radial-gradient(circle_at_40%_35%,#a274e6,#4b2a86)]';

/**
 * docs/SPEC-avatar-picker.md: the player's avatar in a circle `size` px wide — the avatar picked on /me (this browser,
 * `prefs.avatar`), else the default one (docs/SPEC-avatar-art.md: DEFAULT_AVATAR). The picture fills the circle edge to
 * edge (no gap inside the caller's border). `pick` shows a given avatar instead of the current one (the picker's cells).
 * `fill`: take the parent's box instead (e.g. the lobby card on a short screen).
 *
 * docs/SPEC-avatar-frames.md: the equipped frame (`frame` overrides it; null = none) goes on top, its hole on the circle; it is
 * bigger than the circle and spills out of the box (no clicks). `fit`: the box holds the whole frame instead, the avatar
 * shrunk into its hole (the picker's frame cells).
 */
export function PlayerAvatar({
  size,
  pick,
  frame,
  fit = false,
  fill = false,
  class: cls,
}: {
  size: number;
  pick?: string;
  frame?: string | null;
  fit?: boolean;
  fill?: boolean;
  class?: string;
}) {
  const { prefs } = useServices();
  const picked = useStore(prefs.avatar);
  const l = useLoadout();
  const src = avatarSrc(shownAvatar(pick ?? picked))!;
  const art = frameArt(frame === undefined ? l.equipped.frame : frame);
  const img = <img class="absolute inset-0 block size-full object-cover" src={src} alt="" />;
  const box = fill ? undefined : { width: `${size}px`, height: `${size}px` };

  if (art && fit) {
    // the frame fills the box; the avatar's circle is the hole: diameter 2r, centred on (x, y), all as shares of the box
    const { x, y, r } = art.hole;
    return (
      <span class={cn('relative block flex-none', fill && 'size-full', cls)} style={box}>
        <span class={cn(DISC, 'absolute')} style={{ left: `${(x - r) * 100}%`, top: `${(y - r) * 100}%`, width: `${2 * r * 100}%`, height: `${2 * r * 100}%` }}>
          {img}
        </span>
        <img class="pointer-events-none absolute inset-0 block size-full" src={art.src} alt="" />
      </span>
    );
  }
  return (
    <span class={cn('relative block flex-none', fill && 'size-full', cls)} style={box}>
      <span class={cn(DISC, 'relative size-full')}>{img}</span>
      {art ? (
        // the frame is 1 / 2r times the circle; its hole centre (x, y) on the circle's centre. docs/SPEC-pve-flawless.md §5: one
        // reaching further than FRAME_REACH_MAX is drawn smaller (`k`), its ring over the avatar's rim, so no box cuts it
        <img
          class="pointer-events-none absolute block max-w-none"
          src={art.src}
          alt=""
          style={(() => {
            const k = Math.min(1, FRAME_REACH_MAX / art.reach) / (2 * art.hole.r);
            return { width: `${100 * k}%`, left: `${50 - art.hole.x * 100 * k}%`, top: `${50 - art.hole.y * 100 * k}%` };
          })()}
        />
      ) : null}
    </span>
  );
}
