/**
 * docs/SPEC-asset-tiers.md §1.1, §1.2: which load tier every shipped file belongs to, and the size caps. The one source:
 * the loader (assets/loader.ts, through vite.config.ts `__ASSET_TIERS__`) and the build's manifest script
 * (scripts/asset-manifest.mjs, which fails the build on a file no rule covers) both read this table.
 *
 * Tiers: 1 start-up (index.html, the main program and the chunks it imports statically, CSS, Nunito, logo) · 2 the lobby
 * (the start prompt waits for it) · 3 every match needs it (loaded after tier 2) · 4 known once a match is found ·
 * 5 loaded when used (a page, a picker) · 6 idle preload (music, sounds). `null`: never fetched by the game page (crawler
 * images, the static side pages, licences, source maps, the manifest itself).
 *
 * New outfits, staff skins, maps and effect skins go in tier 4 or 5, never 2 or 3 (§1.1).
 * The table is the default loadout (no outfit, the wand). The player's own outfit and staff join tier 2 at run time
 * (main.tsx: `loader.expect(2, …)`), whatever their row says.
 *
 * Plain TypeScript with no imports: Node runs it through tsx for the manifest script.
 */

export type Tier = 1 | 2 | 3 | 4 | 5 | 6;

export interface TierRule {
  /**
   * A path relative to dist/ (no query): `*` is any run of characters but `/`, `**` any run, `{a,b}` either. `@entry` is
   * every file index.html loads by itself (the entry script, its modulepreloads, the stylesheet).
   */
  match: string;
  tier: Tier | null;
}

/** First matching rule wins. */
export const TIER_RULES: readonly TierRule[] = [
  // never fetched by the game page
  { match: '**/*.map', tier: null }, // hidden source maps; the server answers 404
  { match: 'asset-manifest.json', tier: null },
  { match: '{og-image*.jpg,robots.txt,sitemap.xml,icon-*.png,apple-touch-icon.png}', tier: null },
  { match: '{faq,how-to-play,privacy,terms,data-deletion}.html', tier: null },
  { match: 'assets/fonts/*-OFL.txt', tier: null },
  // docs/SPEC-invite-page.md §1.1: the invite page /invite/ and its own entry (script, stylesheet); the game page never fetches them
  { match: 'invite/index.html', tier: null },
  { match: 'assets/invite-*.{js,css}', tier: null },
  { match: 'assets/invite/*', tier: null }, // its art (phase 2)

  // 1 start-up
  { match: '@entry', tier: 1 },
  { match: '{index.html,splash-gate.js,favicon.ico,favicon-96.png,manifest.webmanifest}', tier: 1 },
  // docs/SPEC-seo-zh.md §2: the Chinese home page, made from index.html; a load fetches one of the two, never both
  { match: 'zh-tw/index.html', tier: 1 },
  { match: 'assets/logo.svg', tier: 1 },
  { match: 'assets/fonts/Nunito.woff2', tier: 1 },

  // 2 the lobby
  { match: 'assets/{WebGLRenderer,browserAll,webworkerAll,init,getPo2TextureFromSource}-*.js', tier: 2 }, // Pixi's renderer (the lobby's figures: scene/figureRenderer.ts)
  { match: 'assets/backgrounds/{lobby_sky,lobby_plaza,sky_fx}.webp', tier: 2 }, // ui/LobbyBackdrop.tsx, ui/CloudVeil.tsx
  // the lobby circle as it first shows (components/LobbyCircle.tsx; the floating debris DEBRIS uses are there at rest)
  { match: 'assets/sprites/lobby_circle/{sigil,gear_l,gear_m,gear_s,sigil_runes,frame,ruins,debris_0{1,3,4,6}}.webp', tier: 2 },
  { match: 'assets/sprites/{wizard_rig.png,wizard_staff_wand.png}', tier: 2 }, // the body, the default loadout's staff
  { match: 'assets/sprites/{islands.webp,weapon_icons.png}', tier: 2 }, // the lobby wizard's island, the weapon button
  { match: 'assets/sprites/{nav_*,event_*,player_card.webp,mode_button.webp,mode_icon_*.webp,weapon_button.webp,level_tag.webp}', tier: 2 },
  { match: 'assets/sprites/rank_*_s.webp', tier: 2 }, // the rank badges' small copies (components/Arena.tsx ArenaBadge): the lobby card's rank chip
  { match: 'assets/avatars/01_arcane_purple.webp', tier: 2 }, // DEFAULT_AVATAR, on the lobby's player card

  // 3 every match: the match's code (client.ts, loaded as `js:GameScene`), the sky, the name plates, the effects any
  // staff uses (load.ts SHARED_FX), every weapon's default staff (the stand-in for a skin not in yet, §1.5)
  // (the chunks named after modules the match scene imports alone, or with a later page: vineFx with /demo, staffSkinFx with the shop;
  // frameLoop and shieldFx, the teleport and shield effects, with the shop's and /wizard's previews: docs/SPEC-shop-fx-preview.md §7)
  { match: 'assets/{GameScene,vineFx,BitmapFont,CanvasRenderer,staffSkinFx,frameLoop,shieldFx}-*.js', tier: 3 },
  // VITE_DEMO builds only: what the match stage shares with /dungeon's stage is split out of GameScene's chunk
  { match: 'assets/SelfInput-*.js', tier: 3 },
  { match: 'assets/backgrounds/sky.jpg', tier: 3 },
  { match: 'assets/sprites/{name_plate.png,wizard_staff_{fire,frost,thunder,vine}.png}', tier: 3 },
  { match: 'assets/sprites/{teleport,cast,hit_ring,death_shards,shield_dome,miss_puff}.webp', tier: 3 },
  // the lobby circle's gold inlay (the match-found flash: a match is never found before tier 3); its lit copies are fetched
  // once tier 3 is in (LobbyCircle LIT_FILES, docs/SPEC-page-chrome-preload.md §1: the lobby_circle/* row of tier 5)
  { match: 'assets/sprites/lobby_circle/{frame_gold,ruins_gold}.webp', tier: 3 },
  // docs/SPEC-page-chrome-preload.md §2: every page's frame (.panel), the painted buttons and the small stone frame (.stone),
  // preloaded with tier 3 (main.tsx preloadRest), so a page's frame is in when the page first opens
  { match: 'assets/sprites/{ui_panel.webp,ui_btn_stone.webp,ui_btn_gold.webp,ui_btn_gold_gem.webp,stone_frame.png}', tier: 3 },

  // 4 known once a match is found (or a room's players are): a staff's own effects and the effect skins (load.ts
  // WEAPON_FX, loadSkinFx), the outfits and staff skins (scene/wizardRig.ts ensureWizardArt; the shop and /wizard
  // load the ones they show when opened)
  { match: 'assets/sprites/{arcane,fire,frost,frost_coat,vine,tele_*,shield_*}.webp', tier: 4 },
  // docs/SPEC-wind-staff.md (trial): the wind staff's effects code, fetched once a match has a wind staff in it (GameScene needWind)
  { match: 'assets/windFx-*.js', tier: 4 },
  { match: 'assets/sprites/{outfit_*,wizard_staff_wskin_*}.png', tier: 4 },

  // 5 loaded when used
  // fxPreview: the effect previews of the shop and /wizard (docs/SPEC-shop-fx-preview.md), imported when one plays
  { match: 'assets/{ShopPage,WizardPage,TutorialPage,GmPage,DemoPage,DungeonPage,DungeonScene,WebGPURenderer,fxPreview}-*.js', tier: 5 },
  // docs/SPEC-pve-entrance.md §1.9: the player's dungeon pages (the chapter map and 備戰室, the run) and what they share with
  // each other, /dungeon and the dungeon's scene (its layout helpers, the run's session, the name matching) — fetched when visited;
  // docs/SPEC-pve-grimoire.md §4, docs/SPEC-pve-run-polish.md §4: the book (/grimoire, a layer over the map; fetched when first opened)
  // (purify: docs/SPEC-pve-run-polish.md §3, the purification's timing, shared by the run's page and the dungeon's scene)
  // (docs/SPEC-pve-entry-smooth.md §1: mapEntry, imported by the lobby's START with 副本 picked ahead of the map; with it the
  // grimoire's parts, components/Grimoire.tsx, which the map, the book and the run's card share, came out as a chunk of their own)
  { match: 'assets/{ChapterPage,RunPage,chapterLayout,session,typing,GrimoirePage,purify,mapEntry,Grimoire}-*.js', tier: 5 },
  // VITE_DEMO builds only: `?fake=1`'s stand-in for the server's player path, and the fake room it shares with /dungeon
  { match: 'assets/{devStub,fakeRoom}-*.js', tier: 5 },
  // the dungeon's painted ground and each stage's overlay over it (DungeonScene GROUND_ART), when a run's stage is drawn
  { match: 'assets/backgrounds/dungeon_*.webp', tier: 5 },
  // a chapter map's island, its nodes' areas and its hit map (chapterLayout CHAPTER_ART), when the map is opened
  { match: 'assets/sprites/chapter_*', tier: 5 },
  // docs/SPEC-pve-run-polish.md 素材: the monsters' portraits (dungeon/stageArt.ts `monsterPortrait`), with the chapter map's
  // art (the 備戰室, entered from the map, shows them); the purification scroll (the run's inscription), with the run's ground
  { match: 'assets/sprites/monster_{mossling,stump,bloom,stag}.webp', tier: 5 },
  { match: 'assets/sprites/dungeon_scroll.webp', tier: 5 },
  // docs/SPEC-pve-open-entry-art.md §3: the grimoire's art (components/Grimoire.tsx: the book, the bar's frame and fill, the
  // closed-book icon, the wax-seal star, the sparkle), with the chapter map's art (the map shows its key; the book opens over it)
  { match: 'assets/sprites/grimoire_{book,bar_frame,bar_fill,icon,star,sparkle}.webp', tier: 5 },
  // docs/SPEC-pve-flawless.md §5: the flawless seal (the 備戰室, the map's nodes, the result card, the run's scroll, /me) and
  // the run's "flawless so far" gem, whole and shattered (DungeonScene), fetched when one of them shows
  { match: 'assets/sprites/flawless_{seal,gem,gem_shattered}.webp', tier: 5 },
  // docs/SPEC-pve-monster-art.md §1: the monsters' pose sheets on the run's stage (DungeonScene, dungeon/monsterSheets.ts),
  // fetched with the run's ground
  { match: 'assets/sprites/dungeon_{mossling,stump,bloom,stag}.webp', tier: 5 },
  { match: 'assets/shareImage-*.js', tier: 5 }, // docs/SPEC-share-menu.md §1.2: the share picture, when the share menu opens
  { match: 'assets/{avatars,frames,sprites/fx_icons}/*', tier: 5 },
  { match: 'assets/sprites/{ui_*,stone_frame.png,lobby_runes_*,lobby_magic_circle_symmetric.webp,lobby_ring_only.webp,wizard_staff.png}', tier: 5 },
  { match: 'assets/sprites/lobby_circle/*', tier: 5 }, // pictures of the circle's art pipeline that nothing draws now
  // the lobby's mode picker, when it opens: its parchment, the cards' frames and paintings (scripts/build-mode-cards.py)
  { match: 'assets/sprites/rank_{apprentice,novice,mage,runecaster,elementalist,arcanist,archmage,legend}.webp', tier: 5 }, // the rank badges at full size: the ranks and season dialogs
  { match: 'assets/sprites/rank_sage.webp', tier: 6 }, // docs/SPEC-rank-divisions.md §1: the rank taken out (kept, never drawn)
  // (docs/SPEC-pve-open-entry-art.md §2: the dungeon's card painting with the other three)
  { match: 'assets/sprites/{mode_panel,mode_frame_*,mode_casual,mode_ranked,mode_custom,mode_dungeon}.webp', tier: 5 },
  { match: 'assets/CREDITS*.md', tier: 5 }, // the settings page's credits
  { match: 'assets/fonts/Alegreya-Medium-latin.woff2', tier: 5 }, // the stylesheet fetches it when an English heading is drawn

  // 6 idle preload
  { match: 'assets/{music,sfx}/*', tier: 6 },
];

/**
 * docs/SPEC-asset-tiers.md §1.2: size caps, about 15 % over the measured size; compressed bytes (gzip for text, as stored for images and fonts), for the files a fresh visit with the
 * default loadout fetches before it can play. `npm run assets:check` fails above them. Raising one is a change to this
 * file, so it shows in review.
 */
export const TIER_CAPS: readonly { tiers: readonly Tier[]; maxKB: number }[] = [
  // measured 422 KB — measured + 15 %
  { tiers: [1], maxKB: 490 },
  // the default loadout's lobby: measured 1,209 KB (2026-11-22: the circle re-encoded, its runes in one sheet, its lit and
  // gold copies moved to tier 3) — measured + 15 %, under the spec's 1,800
  { tiers: [2], maxKB: 1400 },
  // measured 3,042 KB — the spec's 3,200 (measured + 15 % would be 3,500)
  { tiers: [1, 2, 3], maxKB: 3200 },
];

/** The rule pattern as a RegExp (whole path). */
export function globRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
      if (glob[i + 1] === '/') i++; // `**/` also matches nothing
    } else if (c === '*') re += '[^/]*';
    else if (c === '{') re += '(?:';
    else if (c === '}') re += ')';
    else if (c === ',') re += '|';
    else re += c.replace(/[.+?^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

const COMPILED = TIER_RULES.map((r) => ({ ...r, re: r.match === '@entry' ? null : globRegExp(r.match) }));

/**
 * The tier of a dist-relative path; `undefined` when no rule covers it. `entry` holds the files index.html loads itself
 * (only the manifest script knows them; at run time the main program is already in).
 */
export function tierOf(path: string, entry?: ReadonlySet<string>): Tier | null | undefined {
  for (const r of COMPILED) {
    if (r.re ? r.re.test(path) : entry?.has(path)) return r.tier;
  }
  return undefined;
}
