import { cn } from 'cn';
import { useEffect, useState } from 'preact/hooks';
import { MUSIC_OFF, MUSIC_ON, SPEAKER_OFF, SPEAKER_ON } from '../audio/wire.js';
import { SFX_NAMES, type Sfx } from '../audio/sfx.js';
import { useT } from '../i18n/index.js';

/** A row's icon cell and label (shared with the settings page's other rows). */
export const SET_ICO = 'flex size-[22px] flex-none items-center justify-center text-muted';
export const SET_LABEL = 'flex min-w-0 flex-1 flex-col gap-0.5 text-[17px] font-semibold';
export const SET_SMALL = 'text-xs font-normal text-muted';

/** v2.33: the on/off switch's two looks, shared with the language buttons on /settings. */
// docs/SPEC-button-art.md: on / chosen is the primary gold (was the self green)
export const SWITCH_ON = 'border-gold-deep bg-gold text-gold-ink';
export const SWITCH_OFF = 'border-edge bg-sunk text-muted';

/** A /settings row: icon, label, and an on/off switch (v2.18.5). */
export function ToggleRow({ id, icon, label, hint, on, onToggle }: { id: string; icon?: string; label: string; hint?: string; on: boolean; onToggle: () => void }) {
  const t = useT();
  return (
    <div class="flex items-center gap-3 border-b-2 border-rule px-0.5 py-2.5">
      {icon ? <span class={SET_ICO} dangerouslySetInnerHTML={{ __html: icon }} /> : <span class={SET_ICO} />}
      <label class={SET_LABEL} for={id}>
        {label}
        {hint ? <small class="text-xs font-normal text-muted">{hint}</small> : null}
      </label>
      <button id={id} type="button" role="switch" aria-checked={on} class={cn('focus-ring relative h-8 w-[76px] flex-none cursor-pointer rounded-xs border-2 p-0 font-game text-[13px] font-bold phone:before:absolute phone:before:-inset-x-0.5 phone:before:-inset-y-1.5', on ? SWITCH_ON : SWITCH_OFF)} onClick={onToggle}>
        <span class={cn('absolute top-0.5 size-6 transition-[left] duration-[120ms]', on ? 'left-[calc(100%-26px)] bg-gold-deep' : 'left-0.5 bg-muted')} />
        <span class={cn('absolute top-1/2 -translate-y-1/2', on ? 'left-3' : 'right-3')}>{on ? t.settings.on : t.settings.off}</span>
      </button>
    </div>
  );
}

/** Sound effects + music switches (v2.18.5: moved from the lobby's corner to /settings, with words); v2.34.6: the volume slider. */
export function SoundRows({ sfx }: { sfx: Sfx }) {
  const [muted, setMuted] = useState(sfx.isMuted);
  const [music, setMusic] = useState(sfx.isMusicOn);
  const [volume, setVolume] = useState(() => Math.round(sfx.currentVolume * 100));
  const t = useT();
  useEffect(() => {
    const offMute = sfx.onMuteChange(setMuted);
    const offMusic = sfx.onMusicChange(setMusic);
    return () => {
      offMute();
      offMusic();
    };
  }, [sfx]);
  return (
    <>
      <ToggleRow
        id="muteBtn"
        icon={muted ? SPEAKER_OFF : SPEAKER_ON}
        label={t.settings.sfx}
        on={!muted}
        onToggle={() => {
          void sfx.resume();
          if (!sfx.toggleMute()) sfx.play('key');
        }}
      />
      <ToggleRow
        id="musicBtn"
        icon={music ? MUSIC_ON : MUSIC_OFF}
        label={t.settings.music}
        hint={muted ? t.settings.musicMutedHint : undefined}
        on={music}
        onToggle={() => {
          void sfx.resume();
          sfx.toggleMusic();
        }}
      />
      <div class="flex items-center gap-3 border-b-2 border-rule px-0.5 py-2.5">
        <span class={SET_ICO} />
        <label class={SET_LABEL} for="volume">
          {t.settings.volume}
        </label>
        <input
          id="volume"
          type="range"
          min="0"
          max="100"
          step="5"
          value={volume}
          class="w-[150px] flex-none cursor-pointer accent-gold-deep phone:h-11"
          onInput={(e) => {
            const v = Number(e.currentTarget.value);
            setVolume(v);
            sfx.setVolume(v / 100);
          }}
          onChange={() => {
            void sfx.resume();
            sfx.play('key'); // hear the new level
          }}
        />
        <span class="w-10 flex-none text-right text-sm text-muted tabular-nums">{volume}</span>
      </div>
    </>
  );
}

/** The `?sfxtest=1` sound board. */
const SFX_BTN = 'tap-frame rounded-xs border border-edge bg-[rgb(5_13_26/0.8)] px-[7px] py-[3px] text-[11px] text-muted hover:text-fg';
export function SfxTest({ sfx }: { sfx: Sfx }) {
  const [next, setNext] = useState<string | null>(null);
  return (
    <div id="sfxtest" class="mx-auto mt-3.5 flex max-w-[640px] flex-wrap justify-center gap-1">
      {SFX_NAMES.map((name) => (
        <button key={name} type="button" class={SFX_BTN} onClick={() => void sfx.resume().then(() => sfx.preview(name))}>
          {name}
        </button>
      ))}
      <button
        type="button"
        class={SFX_BTN}
        onClick={() =>
          // Music preview: switch between the lobby and battle loops (forces music on).
          void sfx.resume().then(() => {
            if (sfx.isMuted) sfx.setMuted(false);
            if (!sfx.isMusicOn) sfx.setMusicOn(true);
            const to = sfx.lobbyMusic ? 'battle' : 'lobby';
            sfx.setMusic(to);
            // No GO on the sound board: hear the battle track open, not muffled (spec v2.25 §2.1).
            sfx.openMusic();
            setNext(to === 'lobby' ? 'battle' : 'lobby');
          })
        }
      >
        {next ? `play music (${next} next)` : 'play music'}
      </button>
    </div>
  );
}
