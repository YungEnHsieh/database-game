# Audio credits

The sound effects in `assets/sfx/` marked **ElevenLabs (generated)** below were generated with ElevenLabs sound effects under a paid plan that licenses commercial use (SPEC-sfx-round2 §6); they are not CC0. The same goes for the result music `assets/music/win|lose` and the scene tracks `assets/music/ruins|ruins-b|ruins-calm|town|town-calm|sky` (ElevenLabs music).
Every other sound effect in `assets/sfx/` and the lobby music `assets/music/lobby` are **CC0 1.0 (public domain)**,
https://creativecommons.org/publicdomain/zero/1.0/; attribution is not required, it is given anyway.
The three battle tracks `assets/music/battle-a|b|c` are **CC BY 4.0**, https://creativecommons.org/licenses/by/4.0/, credited as follows:

- battle-a: "Adventures in Adventureland" Kevin MacLeod (incompetech.com) — Licensed under Creative Commons: By Attribution 4.0 License — http://creativecommons.org/licenses/by/4.0/
- battle-b: "Thatched Villagers" Kevin MacLeod (incompetech.com) — Licensed under Creative Commons: By Attribution 4.0 License — http://creativecommons.org/licenses/by/4.0/
- battle-c: Little Epic Journey by Alexandr Zhelanov — https://www.youtube.com/c/AlexandrZhelanovsMusic — CC BY 4.0

The licence was checked on each source page on 2026-11-01 (sound effects, v2.26) and 2026-10-31 / 2026-11-01 (music).

Each sound ships as `.ogg` (Vorbis) and `.m4a` (AAC); the client picks one with `canPlayType`.
Sound effects (v2.26) were cut to the material at their onset (long chime / wind recordings: the loudest window), faded, converted to mono and peak-normalized to -1 dBFS (masters in `data/audio-masters/v2.26-sfx/`, not in the repo); the per-sound playback gain lives in `sfx.ts` (`SAMPLE_GAIN`). freesound items are the site's 128 kbps previews for now. Music was cut at sample-exact loop points (see the table; the client loops `loopStart` → end of file) and loudness-matched to the lobby track with plain gain; the battle tracks are encoded at 96 kbps Vorbis / 128 kbps AAC, the lobby at 64 kbps.

## Sources

| Pack / item | Author | Page |
|---|---|---|
| Impact Sounds | Kenney (kenney.nl) | https://kenney.nl/assets/impact-sounds |
| 100 CC0 metal and wood SFX | rubberduck (OpenGameArt, CC0) | https://opengameart.org/content/100-cc0-metal-and-wood-sfx |
| 100 CC0 SFX #2 | rubberduck (OpenGameArt, CC0) | https://opengameart.org/content/100-cc0-sfx-2 |
| 40 CC0 water / splash / slime SFX | rubberduck (OpenGameArt, CC0) | https://opengameart.org/content/40-cc0-water-splash-slime-sfx |
| 80 CC0 RPG SFX | rubberduck (OpenGameArt, CC0) | https://opengameart.org/content/80-cc0-rpg-sfx |
| Children's Xylophone | AntumDeluge (OpenGameArt, CC0) | https://opengameart.org/content/childrens-xylophone |
| RPG Sound Pack | artisticdude (OpenGameArt, CC0) | https://opengameart.org/content/rpg-sound-pack |
| Wind | IgnasD (OpenGameArt, CC0) | https://opengameart.org/content/wind |
| Fire Staff Sound Effects | LEGIT Audio (OpenGameArt, CC0) | https://opengameart.org/content/fire-staff-sound-effects |
| freesound #219162 "FrogBlock05.wav" | Jagadamba (freesound, CC0) | https://freesound.org/people/Jagadamba/sounds/219162/ |
| freesound #244982 "Wing Flap (Flag Flapping) 5a" | ani_music (freesound, CC0) | https://freesound.org/people/ani_music/sounds/244982/ |
| freesound #373586 "Marimba - F#5 (Marimba_hit_Outrigger_G4_loud_01.wav)" | sgossner (freesound, CC0) | https://freesound.org/people/sgossner/sounds/373586/ |
| freesound #375701 "Log Drum (slitdrum3_p_4.wav)" | sgossner (freesound, CC0) | https://freesound.org/people/sgossner/sounds/375701/ |
| freesound #424250 "Wind Chimes Loop" | mogalini (freesound, CC0) | https://freesound.org/people/mogalini/sounds/424250/ |
| freesound #460980 "djembe_hit9 (rim).wav" | Infinita08 (freesound, CC0) | https://freesound.org/people/Infinita08/sounds/460980/ |
| freesound #555545 "wood_block.ogg" | stwime (freesound, CC0) | https://freesound.org/people/stwime/sounds/555545/ |
| freesound #692828 "Woodblock-soft.wav" | hollandm (freesound, CC0) | https://freesound.org/people/hollandm/sounds/692828/ |
| freesound #764657 "ice cracking" | getwecked (freesound, CC0) | https://freesound.org/people/getwecked/sounds/764657/ |
| freesound #800113 "quartz crystal tapping ceramic plate-002.wav" | CVLTIV8R (freesound, CC0) | https://freesound.org/people/CVLTIV8R/sounds/800113/ |
| freesound #802833 "Sifting Through Loose Marimba Keys Notes Blocks11.wav" | CVLTIV8R (freesound, CC0) | https://freesound.org/people/CVLTIV8R/sounds/802833/ |
| freesound #72190 "whip02.wav" | snowflakes (freesound, CC0) | https://freesound.org/people/snowflakes/sounds/72190/ |
| freesound #714261 "magic-sound" | SkySpeira (freesound, CC0) | https://freesound.org/people/SkySpeira/sounds/714261/ |
| freesound #562196 "snd_fragment_retrieve.wav" | gristi (freesound, CC0) | https://freesound.org/people/gristi/sounds/562196/ |
| freesound #660526 "Crystal insertion.ogg" | Joachim_Berger (freesound, CC0) | https://freesound.org/people/Joachim_Berger/sounds/660526/ |
| Town Theme RPG | cynicmusic | https://opengameart.org/content/town-theme-rpg |
| Adventures in Adventureland | Kevin MacLeod (https://incompetech.com) | https://incompetech.com/music/royalty-free/index.html?isrc=USUAN2100029 |
| Thatched Villagers | Kevin MacLeod (https://incompetech.com) | https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100720 |
| Little Epic Journey | Alexandr Zhelanov | https://opengameart.org/content/little-epic-journey |

## Sound effects (`assets/sfx/`)

| File | Used for (sfx name) | Source file |
|---|---|---|
| key | `key`: each keystroke | ElevenLabs (generated): prompt "A tiny soft wooden rune tap with a faint breath of air, very short, dry." |
| miss | `miss`: the chant fails | ElevenLabs (generated): prompt "A spell fizzling out: the magic deflates, slides down in pitch and ends in a soft puff of smoke." |
| deny | `deny`: an ultimate without the rage for it | ElevenLabs (generated): prompt "A spell tries to start and chokes: a short rising magical hum abruptly cut off by a dull low empty thud, dry." |
| shoot-staff | `shoot.staff`: a staff is swung (every staff, one sound) | ElevenLabs (generated): prompt "A quick wizard staff swing, a light clean whoosh through the air with a faint shimmer." |
| ultShoot-wand | `ultShoot.wand`: CAPS ultimate cast, one per staff (SPEC-sfx-round2) | ElevenLabs (generated): prompt "A powerful ultimate spell is cast: a humming orb of warm arcane energy, resonant, smooth and deep, a soft pulse, gathers quickly and bursts out in a big release." |
| ultShoot-fire | `ultShoot.fire` | ElevenLabs (generated): prompt "A huge fireball is launched: a roaring burst of flame and a hot whoosh." |
| ultShoot-frost | `ultShoot.frost` | ElevenLabs (generated): prompt "A grand ice spell released: angelic choir blooming with glittering ice crystals, wide and bright, light, no bass." |
| ultShoot-thunder | `ultShoot.thunder`: "wom!" at 0 s, the charge from 0.97 s to the strike at 2.0 s (two generations put together) | ElevenLabs (generated): prompt "One short hard electric hum pulse, wom!, a punchy burst of charged energy that stops at once, dry. + A faint small electric current crackling, tiny sparks fizzing continuously, thin and quiet." |
| ultShoot-vine | `ultShoot.vine` | ElevenLabs (generated): prompt "Nature magic: many seeds flung outward at once, a leafy swishing burst with a soft woody creak." |
| hit-wand | `hit.wand` | ElevenLabs (generated): prompt "A magic projectile, a humming orb of warm arcane energy, resonant, smooth and deep, a soft pulse, flies through the air for one second, then lands on its target with a soft muffled resonant thump." — the hit half of the same generation as `flight-wand` |
| hit-fire | `hit.fire` | ElevenLabs (generated): prompt "A fireball impact: a short puff of bursting flame with a crackle." |
| hit-frost | `hit.frost` | ElevenLabs (generated): prompt "An ice bolt impact: a short crisp frosty crunch with a glassy tinkle." |
| hit-ult-thunder | `hit.ult.thunder`: the thunder ultimate's bolt lands | ElevenLabs (generated): prompt "A massive lightning bolt strikes: one enormous sharp thunderclap crack and a deep booming rumble rolling away." |
| hit-ult-wand, hit-ult-fire, hit-ult-frost, hit-ult-vine | `hit.ult.<staff>`: an ultimate lands | the same file as that staff's `hit-<staff>` (played louder) until each gets its own |
| vineWake | `vineWake`: a vine wizard's vines wake | ElevenLabs (generated): prompt "Magical vines awaken: a quick leafy rustle and a woody stretch that blooms into a soft nature chime, alive." |
| hit-vine | `hit.vine`: a vine seed lands | ElevenLabs (generated): prompt "A magic seed lands and bursts into leaves: a soft earthy thump with a quick leafy rustle and a small green sprout pop, short, no fire." |
| vineGrow | `vineGrow`: an island's vines grow a layer | ElevenLabs (generated): prompt "Magic vines sprouting and creeping quickly over stone: a soft woody creak and stretch with rustling leaves, gentle, short." |
| vineBurn | `vineBurn`: a fire burns an island's vines away | ElevenLabs (generated): prompt "Dry vines catch fire and burn away at once: a quick whoosh of flame, crackling twigs and a hiss of ash, short." |
| teleportFail | `teleportFail`: a teleport lands on a taken island and is thrown back | ElevenLabs (generated): prompt "A magic teleportation fails: a swirling vortex whoosh pulls inward, stutters and jams, then collapses with a rubbery elastic snap back and a puff, the traveller thrown back out." |
| click | `click`: any control pressed | ElevenLabs (generated): prompt "A single tiny soft wooden button tap, dry, very short, subtle user interface click." |
| panelOpen | `panelOpen`: a page opens | ElevenLabs (generated): prompt "An old parchment scroll unrolling quickly: a soft papery rustle with a faint magical shimmer, short, subtle." |
| purchase | `purchase`: bought in the shop | ElevenLabs (generated): prompt "A purchase in a wizard shop: a small pouch of gold coins jingles and a bright little magical chime confirms, short." |
| levelUp | `levelUp`: a level gained (results page) | ElevenLabs (generated): prompt "A wizard levels up: a rising sparkling arpeggio of warm chimes blooming into a bright triumphant shimmer, short fanfare, no drums." |
| rune | `rune`: a lobby rune lights for a typed letter | ElevenLabs (generated): prompt "A single glowing rune lights up: one soft clear glassy chime note with a faint shimmer, very short, gentle." |
| stoneGrind | `stoneGrind`: the lobby circle's rings stop (match found) | ElevenLabs (generated): prompt "Heavy ancient stone rings grinding as they slow to a stop: a low rough stone scrape falling in pitch, short." |
| matchFound | `matchFound`: the lobby circle locks and lights | ElevenLabs (generated): prompt "An ancient stone mechanism locks into place and a magic circle lights up: a deep stone clunk followed by a bright resonant magical chime rising, short." |
| block | `block`: the shield bubble pops on a hit | ElevenLabs (generated): prompt "A soap bubble of magic energy bursting: a wet round pop and a tiny shimmer." |
| splash | `splash`: dodged shot hits the water | ElevenLabs (generated): prompt "A magic bolt misses and drops into water: a small clean splash." |
| teleportOut | `teleportOut` | ElevenLabs (generated): prompt "A wizard vanishes by teleport: a soft pop, then a quick light upward magical whoosh that thins out and is gone, gentle and quiet." |
| teleportIn | `teleportIn` | ElevenLabs (generated): prompt "A wizard appears from a teleport: a quick downward magical whoosh ending in a soft pop." |
| shield | `shield`: shield raised | ElevenLabs (generated): prompt "A magic barrier forms around a wizard: a rounded resonant bubble of energy swelling up, glassy and warm." |
| shieldReady | `shieldReady`: shield cooldown over | ElevenLabs (generated): prompt "A protective ward becomes whole again: a soft inward swell resolving into one gentle singing bowl tone, calm, round, reassuring." |
| freeze | `freeze`: frost ultimate freeze | ElevenLabs (generated): prompt "A wizard is frozen solid in an instant: a crisp, bright, clean crackle of ice snapping into place, ending in a short clear glassy ring." |
| shatter | `shatter`: frost third-stack shatter / a freeze breaks a teleport channel (v2.13) | ElevenLabs (generated): prompt "A block of ice shatters into shards at once: a sharp glassy break, immediate." |
| burn | `burn`: an island on fire, once per fire, as long as it burns | ElevenLabs (generated): prompt "Flames catch on the ground and keep burning steadily for a moment, a crackling fire, then die down.", its burning level held for the 1.5 s the fire lasts (the burning part run twice, cross-faded), out in the last 0.12 s |
| ultReady | `ultReady`: rage full | ElevenLabs (generated): prompt "Magic power fully charged: a rising shimmering chime swell that blooms, empowering." |
| ultWarn | `ultWarn`: enemy typing CAPS | ElevenLabs (generated): prompt "A warning: a low tense magical swell rising quickly, danger coming." |
| kill | `kill`: another wizard died | ElevenLabs (generated): prompt "A great wizard dissolves into magical mist: an airy ethereal whoosh dissipating upward with faint sparkles, solemn." |
| death | `death`: you died | ElevenLabs (generated): prompt "A great wizard dissolves into magical mist: an airy ethereal whoosh dissipating upward with faint sparkles, solemn." |
| countdown | `countdown`: 3-2-1 | ElevenLabs (generated): prompt "A single soft wooden tock, round and clean, short, dry." |
| go | `go`: match starts | ElevenLabs (generated): prompt "One huge deep ceremonial drum hit, a great war drum struck once, resonant and powerful." |
| flight-fire | `flight.fire`: fireball in flight (loop, v2.26 §6.1) | Fire Staff Sound Effects (LEGIT Audio) `LEGIT_FIR_Fire_Staff 4-Audio.wav`, 3 s cross-faded loop; loudness evened out over the loop (SPEC-sfx-round2 §7.6) |
| flight-frost | `flight.frost`: frost bolt in flight (one-shot tail) | ElevenLabs (generated): prompt "An ice crystal slicing through the air: one smooth, clean, cold whoosh with a faint glassy ring, steady, no flutter, no tremolo, fading away." |
| flight-ult-wand | `flight.ult.wand`: an ultimate in flight (one-shot tail), one per staff | ElevenLabs (generated): prompt "A large magic projectile in flight, a humming orb of warm arcane energy, resonant, smooth and deep, a soft pulse, bigger and stronger, travelling through the air and fading away." |
| flight-ult-fire | `flight.ult.fire` | ElevenLabs (generated): prompt "A massive fireball in flight: heavy roaring flames at a constant steady intensity from start to end." |
| flight-ult-frost | `flight.ult.frost` | ElevenLabs (generated): prompt "A blizzard blast travelling: icy wind with glittering crystals, trailing off." |
| flight-ult-thunder | `flight.ult.thunder` | ElevenLabs (generated): prompt "Thunder gathering in the sky before a strike: a rolling rumble with crackling electricity." |
| hit-thunder | `hit.thunder`: struck by the thunder staff's bolt | ElevenLabs (generated): prompt "Struck by a small lightning bolt: a sharp bright crack immediately followed by a short tight thunder thump and a tiny scatter of sparks dying, short, no buzzing, no electric hum." |
| flight-vine | `flight.vine`: the vine seed in flight | ElevenLabs (generated): prompt "A seed is thrown and spirals down through the air with a small leaf fluttering around it: a soft whirling, twirling flutter, light and airy, gently descending." |
| flight-wand | `flight.wand`: wand bolt in flight (one-shot tail) | ElevenLabs (generated): prompt "A magic projectile, a humming orb of warm arcane energy, resonant, smooth and deep, a soft pulse, flies through the air for one second, then lands on its target with a soft muffled resonant thump." — the flight half of one generation, `hit-wand` is its other half |

## Music (`assets/music/`)

| File | Used for | Source | Region cut from the original | loopStart | Gain |
|---|---|---|---|---|---|
| lobby | Lobby and every page outside a match, in turn with `ruins`: each plays through once, then the other (docs/SPEC-lobby-music.md §2.3) | "Town Theme RPG" by cynicmusic (CC0) | 0.1188 s to 94.5313 s (94.413 s, 44.1 kHz) | 0 | 0 dB |
| battle-a | In-match, rotates a → b → c per match | "Adventures in Adventureland" by Kevin MacLeod (CC BY 4.0) | 0 to 213.579592 s (samples 0–9418860, 44.1 kHz) | 142.991361 s (sample 6305919) | 0 dB |
| battle-b | In-match, rotates a → b → c per match | "Thatched Villagers" by Kevin MacLeod (CC BY 4.0) | 0 to 225.549438 s (samples 0–10826373, 48 kHz) | 102.99625 s (sample 4943820) | -0.4 dB |
| battle-c | In-match, rotates a → b → c per match | "Little Epic Journey" by Alexandr Zhelanov (CC BY 4.0) | 0.009083 s to 93.112417 s (samples 436–4469396, 48 kHz) | 0 | -3.4 dB |
| ruins | Lobby, in turn with `lobby` | ElevenLabs music (generated, instrumental, composition plan in four sections): peaceful ancient stone ruins on a floating sky island, about 76 BPM — flute theme over harp arpeggios, a pizzicato cello bass line and held strings; oboe takes the theme with a flute counter-melody and a wordless choir; a contrasting strings-and-celesta section; flute and oboe return together and settle on the opening chord | whole file (103.7 s), leading and trailing silence cut | 0 | −0.8 dB |
| ruins-b | Scene library (not played yet) | ElevenLabs music (generated, instrumental): the same scene and instruments as `ruins`, asked for in one prompt that names each part (moving bass line, harp, inner strings, flute theme, oboe counter-melody, choir, celesta, frame drum) | whole file (105.9 s), silence cut | 0 | +0.1 dB |
| ruins-calm | Scene library (not played yet) | ElevenLabs music (generated, instrumental): the same ruins, sparse and airy, about 70 BPM — slow harp, a far wordless choir pad, gentle strings, a solo flute now and then, distant wind chimes | whole file (107.4 s), silence cut | 0 | +1.4 dB, peaks limited to −1 dBFS |
| town | Scene library (not played yet) | ElevenLabs music (generated, instrumental, composition plan in four sections): cozy town theme of a wizard village in the clouds, about 98 BPM — recorder tune over fingerpicked nylon guitar and a bouncing upright bass; fiddle takes the tune with a recorder counter-melody, accordion and lute; a contrasting clarinet-and-accordion section with glockenspiel; recorder and fiddle return in thirds | whole file (102.9 s), silence cut | 0 | +0.1 dB |
| town-calm | Scene library (not played yet) | ElevenLabs music (generated, instrumental): warm town theme of a fantasy wizard village in the clouds, about 96 BPM — fingerpicked nylon guitar and lute, a recorder folk melody, soft accordion or strings in the second half, light shaker and tambourine | whole file (104.1 s), silence cut | 0 | +0.2 dB, peaks limited to −1 dBFS |
| sky | Scene library (not played yet) | ElevenLabs music (generated, instrumental): home-base theme on floating sky islands under a pastel morning sky, about 88 BPM — lilting harp arpeggios, a warm wooden flute melody, soft strings, a few glockenspiel sparkles | whole file (109.1 s), silence cut | 0 | +0.5 dB |
| win | From the match's end through the results page, you won (docs/SPEC-result-music.md) | ElevenLabs music (generated, instrumental): "Triumphant fantasy victory theme for a wizard duel game. It starts immediately with a bright heroic fanfare of brass and choir, then settles into a warm celebratory orchestral theme with harp, strings and soft chimes. …" | whole file (36 s) | 0 | 0 dB |
| lose | The same, you lost | ElevenLabs music (generated, instrumental): "Defeat music for a fantasy wizard duel game. Begins at once with a low mournful choir and one deep soft bell, then a slow melancholic melody on solo cello and harp, …" | whole file (36 s) | 0 | 0 dB |
