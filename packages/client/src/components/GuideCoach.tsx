import { useRef } from 'preact/hooks';
import { useT } from '../i18n/index.js';
import { useFrame, useServices } from '../services.js';
import { guideCue, type GuideCue } from '../guideCue.js';
import { CueLayer, cueGeometry, type Cue } from './Cues.js';

/**
 * docs/SPEC-game-guide.md §1.6 (docs/SPEC-first-match-teaches.md §1.6): all three game-guide matches (`room.guide`) show this,
 * the only teaching text a match has (§1.10) — one paper tag with one sentence, under the opponent's island (red) or, while the opponent's word or
 * bolt is aimed at me, under an empty island to jump to (green); with my rage full, under the opponent's island in its capitals
 * version (gold). Only while I play (alive, not watching), from GO on. A new island fades the tag in (Cue.appear); a phone's
 * tag names its send key and is kept clear of the on-screen keyboard (`fit`).
 */
export function GuideCoach({ phone }: { phone: boolean }) {
  const { client } = useServices();
  const t = useT();
  const last = useRef<GuideCue | null>(null);
  const cues = useFrame((): Cue[] => {
    const room = client.state.room;
    const me = client.state.self;
    if (!room || !me || client.state.spectating || room.phase !== 'playing' || !me.alive) {
      last.current = null;
      return [];
    }
    const cue = guideCue(room, me.id, client.net.serverNow(), last.current);
    last.current = cue;
    if (!cue) return [];
    const { box, under, keepClear, fit } = cueGeometry(client, phone);
    // §1.6: rage full → the capitals version in gold (a phone names its ultimate key, a toggle, and its send key)
    const text =
      cue.mode === 'ult'
        ? phone
          ? t.match.guideUltLinePhone(t.phone.ult, t.phone.send)
          : t.match.guideUltLine
        : phone
          ? t.match.guideLinePhone(t.phone.send)
          : t.match.guideLine;
    const tone = cue.mode === 'dodge' ? 'self' : cue.mode === 'ult' ? 'rage' : 'enemy';
    return fit(keepClear([{ id: `guide${cue.mode}${cue.island}`, tone, isl: cue.island, at: under(box(cue.island)), text, appear: true }]));
  });
  return <CueLayer cues={cues} />;
}
