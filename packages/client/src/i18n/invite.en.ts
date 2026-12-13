import type { InviteDict } from './invite.zh-TW.js';

/** docs/SPEC-invite-page.md §1.8: the invite page in English (same keys as invite.zh-TW.ts). Draft copy. */
export const inviteEn: InviteDict = {
  pageTitle: 'TypeWizard | An Invitation from the World of Magic',
  langLabel: 'Language',
  sealed: {
    hint: 'You have received a magical invitation',
    tap: 'Tap the envelope to open it',
    envelopeLabel: 'Magical invitation envelope, press to open',
  },
  header: {
    title: 'A Magical Invitation',
    tagline: 'Every word is a spell.',
  },
  body: {
    greeting: 'Dear Wizard,',
    paragraphs: [
      'In a world of floating islands, every word is a spell, and your keyboard is your wand.',
      'TypeWizard is a real-time multiplayer magic game where typing is at the heart of gameplay. Here, typing is more than practice — it is how you cast spells. Type the words on floating islands to teleport, attack, raise shields and even turn the tide of battle.',
      'Your magical journey awaits.',
    ],
  },
  features: {
    heading: 'Discover the Magic',
    words: { title: 'Words Become Spells', desc: 'Type English words to teleport, attack and defend. Typing is the gameplay itself.' },
    duel: { title: 'Speed Meets Strategy', desc: 'Duel in real time, where speed, accuracy and tactical decisions shape every battle.' },
    world: { title: 'Rise as a Wizard', desc: 'Unlock wands, climb the ranks and master a world of magic above the clouds.' },
  },
  play: {
    label: 'Begin Your Adventure',
    sub: 'Free to play · No downloads required',
  },
  about: {
    heading: 'Where the Magic Began',
    paragraphs: [
      'What if typing itself were a way to cast spells? Could learning be a great game in its own right?',
      "That's where TypeWizard began.",
      "We believe learning shouldn't be a task separate from play, but an inseparable part of the gameplay experience.",
    ],
  },
  contact: {
    heading: 'Contact Us',
    note: 'We welcome feedback, educational use, media inquiries and collaboration opportunities.',
    email: 'Email',
    website: 'Website',
    social: 'Social',
  },
  share: {
    heading: 'Share this invitation',
    copy: 'Copy link',
    native: 'Share',
    qr: 'QR code',
    copied: 'Link copied!',
    copyFailed: 'Could not copy automatically. Select the link below to copy it.',
    dialogTitle: 'Share this invitation',
    qrAlt: 'QR code of the invitation link',
    urlLabel: 'Invitation link',
    close: 'Close',
    shareTitle: 'TypeWizard | An Invitation from the World of Magic',
    shareText: 'Your keyboard is your staff. Here is a magical invitation:',
  },
  closing: {
    regards: 'We look forward to meeting you on the floating islands',
    signature: 'The TypeWizard Development Team',
  },
  reseal: 'Reseal',
};
