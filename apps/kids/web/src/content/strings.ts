/**
 * Every UI string. The app's own messaging is English only: Hebrew appears only in mission and section names
 * (glossary.ts), where a child recognises the Hebrew word (נעגל וואסער, ניגון) more readily than a transliteration.
 * Strings stay `Bilingual` (with an empty `he`) so they go through the same <Label> as mission names.
 */
import type { Bilingual } from './glossary.js';

const en = (text: string): Bilingual => ({ he: '', en: text });

/** Parent-facing only (sign-in, connect, parent area): no links out of the child's area (design §9.4). */
export const PRIVACY_URL = 'https://torahlearningtools.com/privacy#missions';

export const S = {
  appName: en('My Missions'),
  // sign in / connect
  grownUpsSignIn: en('Grown-ups: sign in once'),
  emailPlaceholder: en('you@example.com'),
  emailMe: en('Email me a sign-in link'),
  kidsAskParent: en('Kids: ask a parent to help.'),
  unofficial: en('Beta: not fully tested, so check your missions on tzivoshashem.com. Unofficial helper, not run by or affiliated with Tzivos Hashem.'),
  privacyPolicy: en('Privacy policy'),
  checkInbox: en('Check your email'),
  inboxBody: en('We sent a sign-in link. Open it on this device. It works once and expires in 10 minutes. Nothing there? Check spam, or try again.'),
  differentEmail: en('Use a different email'),
  connectTitle: en('Connect Tzivos Hashem'),
  connectBody: en('To show and save missions, this app signs in to tzivoshashem.com for you.'),
  connectUser: en('Tzivos Hashem username'),
  connectUserNote: en('Your username there must be this email address. To use another one, sign out and sign in with that email.'),
  connectPassword: en('Tzivos Hashem password'),
  connectButton: en('Connect'),
  connectPrivacy: en('Your Tzivos Hashem password is encrypted before it is stored and is only used to sign in to tzivoshashem.com. Nothing about your children is stored by this app.'),
  connectRejected: en('tzivoshashem.com did not accept that password. Please try again.'),
  working: en('One moment…'),
  somethingWrong: en('Something went wrong. Please try again.'),
  // picker
  whoIsFilling: en("Who's filling out?"),
  lastTime: en('last time'),
  noMissions: en('No missions'),
  // header / tabs
  dayTab: en('Day'),
  weekTab: en('Week'),
  sound: en('Sound'),
  help: en('Help'),
  switchChild: en('Switch child'),
  // day view
  today: en('Today'),
  notYet: en('Not yet'),
  thatsAll: en("That's all"),
  fillYesterday: en('Fill in yesterday?'),
  goYesterday: en('Yesterday'),
  imDone: en("I'm done!"),
  doneAlready: en('Done ✓'),
  parsha: en('Parshas'),
  noMissionsToday: en('No missions on this day'),
  prevDay: en('Previous day'),
  nextDay: en('Next day'),
  weekClosed: en('This week is closed'),
  loading: en('Loading…'),
  // tiles
  justTapped: en('Tap again to take it back'),
  saving: en('Saving…'),
  saved: en('Saved'),
  tryAgain: en('Try again'),
  savedAskParent: en('Saved! Ask a parent to change it.'),
  less: en('less'),
  more: en('more'),
  backspace: en('Delete'),
  savedNow: en('Saved'),
  starRowOf: en('of'),
  howManyTimes: en('How many times?'),
  thatMany: en('That many?'),
  yes: en('Yes'),
  no: en('No'),
  myGoal: en('My goal'),
  close: en('Close'),
  mandatory: en('Star mission'),
  // week view
  thisWeek: en('This week'),
  lastWeek: en('Last week'),
  twoWeeksAgo: en('Two weeks ago'),
  starMissions: en('Star missions'),
  sometimeThisWeek: en('Sometime this week'),
  myPesukim: en('My Pesukim'),
  pesukimWords: en('Words'),
  pesukimTranslation: en('Translation'),
  pesukimExplanation: en('Explanation'),
  nothingThisWeek: en('No weekly missions'),
  // celebrations
  greatJob: en('Great job!'),
  reportedToday: en('You reported'),
  missionsWord: en('missions'),
  oneMission: en('1 mission'),
  next: en('Next'),
  medalAwarded: en('Medal awarded!'),
  promoted: en('Promoted!'),
  // errors
  askParentSignIn: en('Ask a parent to sign in'),
  askParentConnect: en('Ask a parent to connect Tzivos Hashem'),
  imGrownUp: en("I'm a grown-up"),
  resting: en('The missions are resting.'),
  restingLater: en('Try again later.'),
  retry: en('Try again'),
  noInternet: en('No internet'),
  keepSafe: en("I'll keep your missions safe."),
  okButton: en('OK'),
  syncOk: en('Everything is saved'),
  syncSending: en('Sending…'),
  syncWaiting: en('Waiting to send'),
  syncOff: en('Offline: saved on this device'),
  syncProblem: en("Something didn't save. Tap the orange tiles."),
  // Shabbos
  goodShabbos: en('Good Shabbos!'),
  seeYouShabbos: en('See you after Shabbos'),
  goodYomTov: en('Good Yom Tov!'),
  seeYouYomTov: en('See you after Yom Tov'),
  // parent gate / area
  holdForGrownUps: en('Grown-ups: press and hold'),
  typeNumber: en('Type this number'),
  wrongTryAgain: en('Not quite. Try again.'),
  gateLocked: en('Try again in a minute'),
  parentArea: en('Parent area'),
  signOut: en('Sign out'),
  signOutNote: en('Signs out on this device and clears everything this app keeps here (including missions not yet sent).'),
  language: en('Mission names'),
  langHeEn: en('Hebrew name first'),
  langEnHe: en('English name first'),
  soundOnOff: en('Sound on by default'),
  officialSite: en('Open tzivoshashem.com to fix a mistake (un-tick or lower a number)'),
  sheetsApp: en('Paper sheets app: connect, disconnect or delete the account'),
  lastErrorTitle: en('Last problem'),
  noErrors: en('No problems so far.'),
  shabbosNote: en('The Shabbos and Yom Tov screen is a courtesy, not a halachic safeguard. Times use a representative city for this device’s time zone, with 30 minutes extra at each end (90 minutes when the time zone is not one the app knows).'),
  privacyNote: en('This is an unofficial helper in beta, not run by or affiliated with Tzivos Hashem. It never removes a mark: mistakes are fixed on tzivoshashem.com. On this device it keeps only the last child, colours, sound and language settings and missions not yet sent.'),
  back: en('Back'),
  account: en('Signed in as'),
} as const satisfies Record<string, Bilingual>;

export type StringKey = keyof typeof S;

const EN_ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'] as const;
const EN_TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'] as const;
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'] as const;

/** 10..99 in words, for the parent gate (design §9.1). */
export function numberWords(n: number): string {
  if (!Number.isInteger(n) || n < 10 || n > 99) throw new RangeError(`numberWords: ${n}`);
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  if (tens === 1) return EN_TEENS[ones] ?? '';
  return ones ? `${EN_TENS[tens]}-${EN_ONES[ones]}` : (EN_TENS[tens] ?? '');
}
