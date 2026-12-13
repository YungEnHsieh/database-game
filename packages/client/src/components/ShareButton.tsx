import type { JSX } from 'preact';
import { useLoadout } from '../account/loadout.js';
import { useT } from '../i18n/index.js';
import { platform } from '../platform.js';
import { outfitOf } from '../scene/outfits/index.js';
import { type ShareCode, shareItems } from '../share.js';
import { ShareMenu } from './ShareMenu.js';

/**
 * docs/SPEC-newcomer-path.md §1.4, docs/SPEC-share-menu.md §1.1: the share button — opens the share menu: copy the picture (its two
 * lines `image`, the player's wizard as it is now), copy `sentence` and the `code` link, post to X, Reddit, Bluesky. Nothing
 * when embedded (`platform.siteLinks` false). `class`: the button's look; `icon`: a mark before the word (docs/SPEC-results-secondary-actions.md §1).
 */
export function ShareButton({ code, sentence, image, id, icon, class: cls }: { code: ShareCode; sentence: string; image: readonly [big: string, small: string]; id?: string; icon?: JSX.Element; class?: string }) {
  const t = useT();
  const l = useLoadout();
  if (!platform.siteLinks) return null;
  const spec = { big: image[0], small: image[1], site: t.share.image.site, tagline: t.share.image.tagline, weapon: l.weapon, outfit: outfitOf(l.equipped) };
  // §1.2: the picture's code and files load when the menu first asks for it
  const make = () => import('../shareImage.js').then((m) => m.shareImage(spec));
  return <ShareMenu id={id} label={t.share.button} icon={icon} items={shareItems(code, sentence)} image={make} class={cls} />;
}
