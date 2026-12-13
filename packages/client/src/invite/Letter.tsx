/**
 * docs/SPEC-invite-page.md §1.5: the readable letter, its sections in order (sharing sits outside the paper: InvitePage). The paper (config INVITE_ART.letterPaper)
 * is a layer behind the HTML text, never the text itself.
 */
import type { Locale } from '@typewizard/shared';
import type { Ref } from 'preact';
import type { InviteDict } from '../i18n/invite.zh-TW.js';
import { ArtLayer } from './Envelope.js';
import { FEATURES, INVITE_ART, contactLinks, playHref } from './config.js';
import { IconEnvelope, IconGlobe } from './icons.js';

/** 01 */
function LetterHeader({ t, headingRef }: { t: InviteDict; headingRef?: Ref<HTMLHeadingElement> }) {
  return (
    <header class="inv-section inv-letter-header">
      {INVITE_ART.logo ? <img class="inv-logo" src={INVITE_ART.logo} alt="TypeWizard" /> : <p class="inv-logo-text">TypeWizard</p>}
      <h1 class="inv-h1" ref={headingRef} tabIndex={-1}>{t.header.title}</h1>
      <p class="inv-tagline">{t.header.tagline}</p>
    </header>
  );
}

/** 02 */
function LetterContent({ t }: { t: InviteDict }) {
  return (
    <section class="inv-section inv-body">
      <p class="inv-greeting">{t.body.greeting}</p>
      {t.body.paragraphs.map((p) => <p key={p}>{p}</p>)}
    </section>
  );
}

/** 03: a feature's media slot is drawn only when it has art. */
function GameFeatures({ t }: { t: InviteDict }) {
  return (
    <section class="inv-section" aria-labelledby="inv-features-h">
      <h2 id="inv-features-h" class="inv-h2">{t.features.heading}</h2>
      <ul class="inv-features">
        {FEATURES.map((id) => {
          const media = INVITE_ART.featureMedia[id];
          return (
            <li key={id} class="inv-feature">
              <ArtLayer className="inv-feature-icon" art={INVITE_ART.featureIcons[id]} />
              <div>
                <h3 class="inv-h3">{t.features[id].title}</h3>
                <p>{t.features[id].desc}</p>
              </div>
              {media && <img class="inv-feature-media" src={media} alt="" loading="lazy" />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 04: the letter's main action — the game's lobby. */
function PlayButton({ t, locale }: { t: InviteDict; locale: Locale }) {
  return (
    <section class="inv-section inv-play-wrap">
      <a class="inv-play" href={playHref(locale)}>
        <span class="inv-play-label">{t.play.label}</span>
      </a>
      <p class="inv-play-sub">{t.play.sub}</p>
    </section>
  );
}

/** 05 */
function AboutTeam({ t }: { t: InviteDict }) {
  return (
    <section class="inv-section" aria-labelledby="inv-about-h">
      <h2 id="inv-about-h" class="inv-h2">{t.about.heading}</h2>
      {t.about.paragraphs.map((p) => <p key={p}>{p}</p>)}
    </section>
  );
}

/** 06: only the contacts config.ts has. */
function ContactLinks({ t }: { t: InviteDict }) {
  const links = contactLinks();
  return (
    <section class="inv-section" aria-labelledby="inv-contact-h">
      <h2 id="inv-contact-h" class="inv-h2">{t.contact.heading}</h2>
      <p>{t.contact.note}</p>
      {links.length > 0 && (
        <dl class="inv-contacts">
          {links.map((l) => (
            <div key={l.href} class="inv-contact">
              <dt class="inv-muted">
                {l.kind === 'email' ? <IconEnvelope /> : l.kind === 'website' ? <IconGlobe /> : null}
                {t.contact[l.kind]}
              </dt>
              <dd>
                <a href={l.href} target={l.kind === 'email' ? undefined : '_blank'} rel={l.kind === 'email' ? undefined : 'noopener'}>{l.text}</a>
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

/** 08: the signature and the academy seal slots show only with art. */
function LetterClosing({ t }: { t: InviteDict }) {
  return (
    <footer class="inv-section inv-closing">
      <p class="inv-muted">{t.closing.regards}</p>
      {INVITE_ART.signature && <img class="inv-signature" src={INVITE_ART.signature} alt="" />}
      <div class="inv-signed-row">
        <p class="inv-signed">{t.closing.signature}</p>
        {INVITE_ART.academySeal && <img class="inv-academy-seal" src={INVITE_ART.academySeal} alt="" />}
      </div>
    </footer>
  );
}

export function Letter({ t, locale, headingRef }: { t: InviteDict; locale: Locale; headingRef?: Ref<HTMLHeadingElement> }) {
  return (
    <article class="inv-letter" data-paper-art={INVITE_ART.letterPaper ? '' : undefined}>
      {/* the paper: a 9-slice border-image when there is art (its top band and corners keep their shape), else the placeholder */}
      <div
        class="inv-letter-paper"
        data-art={INVITE_ART.letterPaper ? '' : undefined}
        style={INVITE_ART.letterPaper ? { borderImageSource: `url("${INVITE_ART.letterPaper}")` } : undefined}
        aria-hidden="true"
      />
      <div class="inv-letter-text">
        <LetterHeader t={t} headingRef={headingRef} />
        <LetterContent t={t} />
        <GameFeatures t={t} />
        <PlayButton t={t} locale={locale} />
        <AboutTeam t={t} />
        <ContactLinks t={t} />
        <LetterClosing t={t} />
      </div>
    </article>
  );
}
