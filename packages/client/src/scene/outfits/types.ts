/** docs/SPEC-outfit-art.md: a layer's place in an outfit atlas (x, y, w, h) and its top-left in figure px (ox, oy). */
export interface OutfitBox {
  x: number;
  y: number;
  w: number;
  h: number;
  ox: number;
  oy: number;
}

/** One outfit set's art (scripts/build-outfit.py): its atlas, its extent in figure px, and its layers. */
export interface OutfitArt {
  file: string;
  /** Left and right extent and top (figure px) of its pieces at rest. */
  x0: number;
  x1: number;
  top: number;
  /**
   * `head`: the wizard's head worn under this hat (whole at the top; the default head is cut for the default brim). `hatFront`: the
   * part of the hat in front of that head (drawn over the head and eyes, moving with the hat). `robeFront`: the robe seen through
   * the cape's open front (drawn over the cape's inside, moving with the robe; only with this set's own cape).
   * docs/SPEC-outfit-white.md: no `hatFront` for a hat with the default's brim (the default head's cut already fits it).
   * docs/SPEC-outfit-academy-cape.md: `capeBack`: the whole cape drawn under the robe (moving and bending with the cape); `cape` is
   * then the cape over the robe with its open front erased, and there is no `robeFront`.
   */
  parts: { hat: OutfitBox; robe: OutfitBox; cape: OutfitBox; robeFront?: OutfitBox; capeBack?: OutfitBox; head: OutfitBox; hatFront?: OutfitBox; capeCurl?: OutfitBox; hatCharm?: OutfitBox; capeStars?: OutfitBox; curlStars?: OutfitBox; hatStars?: OutfitBox };
  /* docs/SPEC-star-flow.md: `parts.capeStars` / `curlStars` / `hatStars` are masks (white, the alpha is where the stars show), the
   * size and place of the cape / its curls / the hat. */
  /** docs/SPEC-hat-charm.md: a charm hanging from the hat (`parts.hatCharm`, drawn over the hat): where it hangs (figure px). */
  charm?: { pivot: [number, number] };
  /**
   * docs/SPEC-cape-curl.md: the cape's curls on a layer of their own (`parts.capeCurl`, drawn over the cape): the root — a polyline
   * (x, y pairs, figure px) along the edges where they meet the rest of the cape —, how far from it they do not move (both layers
   * keep the paint there), and their farthest point from it. `tip` (docs/SPEC-cape-curl.md §4): where they sway the most (a curl's
   * hooked end), `tipRoot` its distance from the root.
   */
  curl?: { root: number[]; feather: number; reach: number; tip?: [number, number]; tipRoot?: number };
}
