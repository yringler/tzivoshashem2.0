/** Every UI string as { he, en } (design §5.3: two separate lines, never one mixed sentence). */
import type { Bilingual } from './glossary.js';

export const S = {
  appName: { he: 'המשימות שלי', en: 'My Missions' },
  // sign in / connect (parent-facing: English body, Hebrew title)
  grownUpsSignIn: { he: 'הורים: התחברו פעם אחת', en: 'Grown-ups: sign in once' },
  emailPlaceholder: { he: '', en: 'you@example.com' },
  emailMe: { he: 'שלחו לי קישור', en: 'Email me a sign-in link' },
  kidsAskParent: { he: 'ילדים: בקשו מאבא או אמא', en: 'Kids: ask a parent to help.' },
  unofficial: { he: 'עוזר לא רשמי', en: 'Unofficial helper. Not run by Tzivos Hashem.' },
  checkInbox: { he: 'בדקו את המייל', en: 'Check your email' },
  inboxBody: { he: '', en: 'We sent a sign-in link. Open it on this device. It works once and expires in 10 minutes. Nothing there? Check spam, or try again.' },
  differentEmail: { he: '', en: 'Use a different email' },
  connectTitle: { he: 'חיבור לצבאות ה׳', en: 'Connect Tzivos Hashem' },
  connectBody: { he: '', en: 'To show and save missions, this app signs in to tzivoshashem.com for you.' },
  connectUser: { he: '', en: 'Tzivos Hashem username' },
  connectUserNote: { he: '', en: 'Your username there must be this email address. To use another one, sign out and sign in with that email.' },
  connectPassword: { he: '', en: 'Tzivos Hashem password' },
  connectButton: { he: 'התחבר', en: 'Connect' },
  connectPrivacy: {
    he: '',
    en: 'Your Tzivos Hashem password is encrypted before it is stored and is only used to sign in to tzivoshashem.com. Nothing about your children is stored by this app.',
  },
  connectRejected: { he: '', en: 'tzivoshashem.com did not accept that password. Please try again.' },
  working: { he: 'רגע…', en: 'One moment…' },
  somethingWrong: { he: '', en: 'Something went wrong. Please try again.' },
  // picker
  whoIsFilling: { he: 'מי ממלא היום?', en: "Who's filling out?" },
  lastTime: { he: 'בפעם הקודמת', en: 'last time' },
  noMissions: { he: 'אין משימות', en: 'No missions' },
  // header / tabs
  dayTab: { he: 'היום', en: 'Day' },
  weekTab: { he: 'השבוע', en: 'Week' },
  sound: { he: 'צליל', en: 'Sound' },
  help: { he: 'עזרה', en: 'Help' },
  switchChild: { he: 'החלף ילד', en: 'Switch child' },
  // day view
  today: { he: 'היום', en: 'Today' },
  notYet: { he: 'עוד לא', en: 'Not yet' },
  thatsAll: { he: 'עד כאן', en: "That's all" },
  fillYesterday: { he: 'אתמול?', en: 'Fill in yesterday?' },
  goYesterday: { he: 'לאתמול', en: 'Yesterday' },
  imDone: { he: 'סיימתי!', en: "I'm done!" },
  doneAlready: { he: 'סיימתי ✓', en: 'Done ✓' },
  parsha: { he: 'פרשת', en: '' },
  noMissionsToday: { he: 'אין משימות היום', en: 'No missions on this day' },
  prevDay: { he: 'יום קודם', en: 'Previous day' },
  nextDay: { he: 'יום הבא', en: 'Next day' },
  weekClosed: { he: 'השבוע הזה סגור', en: 'This week is closed' },
  loading: { he: 'טוען…', en: 'Loading…' },
  // tiles
  justTapped: { he: 'לחצו שוב לבטל', en: 'Tap again to take it back' },
  saving: { he: 'שומר…', en: 'Saving…' },
  saved: { he: 'נשמר', en: 'Saved' },
  tryAgain: { he: 'נסה שוב', en: 'Try again' },
  savedAskParent: { he: 'כבר נשמר', en: 'Saved! Ask a parent to change it.' },
  less: { he: 'פחות', en: 'less' },
  more: { he: 'יותר', en: 'more' },
  backspace: { he: 'מחק', en: 'Delete' },
  savedNow: { he: 'כבר נשמר', en: 'Saved' },
  starRowOf: { he: 'מתוך', en: 'of' },
  howManyTimes: { he: 'כמה פעמים?', en: 'How many times?' },
  thatMany: { he: 'וואו!', en: 'That many?' },
  yes: { he: 'כן', en: 'Yes' },
  no: { he: 'לא', en: 'No' },
  myGoal: { he: 'המכסה שלי', en: 'My goal' },
  close: { he: 'סגור', en: 'Close' },
  mandatory: { he: 'משימה חשובה', en: 'Star mission' },
  // week view
  thisWeek: { he: 'השבוע', en: 'This week' },
  lastWeek: { he: 'שבוע שעבר', en: 'Last week' },
  twoWeeksAgo: { he: 'לפני שבועיים', en: 'Two weeks ago' },
  starMissions: { he: 'המשימות החשובות', en: 'Star missions' },
  sometimeThisWeek: { he: 'פעם בשבוע', en: 'Sometime this week' },
  myPesukim: { he: 'הפסוקים שלי', en: 'My Pesukim' },
  pesukimWords: { he: 'מילים', en: 'Words' },
  pesukimTranslation: { he: 'תרגום', en: 'Translation' },
  pesukimExplanation: { he: 'הסבר', en: 'Explanation' },
  nothingThisWeek: { he: 'אין משימות שבועיות', en: 'No weekly missions' },
  // celebrations
  greatJob: { he: 'כל הכבוד!', en: 'Great job!' },
  reportedToday: { he: 'דיווחת על', en: 'You reported' },
  missionsWord: { he: 'משימות', en: 'missions' },
  oneMission: { he: 'משימה אחת', en: '1 mission' },
  next: { he: 'הלאה', en: 'Next' },
  medalAwarded: { he: 'קיבלת מדליה!', en: 'Medal awarded!' },
  promoted: { he: 'עלית בדרגה!', en: 'Promoted!' },
  // errors
  askParentSignIn: { he: 'בקשו מאבא או אמא', en: 'Ask a parent to sign in' },
  askParentConnect: { he: 'בקשו מאבא או אמא', en: 'Ask a parent to connect Tzivos Hashem' },
  imGrownUp: { he: 'אני מבוגר', en: "I'm a grown-up" },
  resting: { he: 'המשימות נחות', en: 'The missions are resting.' },
  restingLater: { he: 'נסו שוב מאוחר יותר', en: 'Try again later.' },
  retry: { he: 'נסה שוב', en: 'Try again' },
  noInternet: { he: 'אין אינטרנט', en: 'No internet' },
  keepSafe: { he: 'המשימות שלך שמורות', en: "I'll keep your missions safe." },
  okButton: { he: 'אוקיי', en: 'OK' },
  syncOk: { he: 'הכל נשמר', en: 'Everything is saved' },
  syncSending: { he: 'שולח…', en: 'Sending…' },
  syncWaiting: { he: 'מחכה לשלוח', en: 'Waiting to send' },
  syncOff: { he: 'אין חיבור', en: 'Offline: saved on this device' },
  syncProblem: { he: 'משהו לא נשמר', en: "Something didn't save. Tap the orange tiles." },
  // Shabbos
  goodShabbos: { he: 'שבת שלום!', en: 'Good Shabbos!' },
  gutShabbos: { he: 'גוט שבת!', en: '' },
  seeYouShabbos: { he: 'נתראה במוצאי שבת', en: 'See you after Shabbos' },
  goodYomTov: { he: 'חג שמח!', en: 'Gut Yom Tov!' },
  gutYomTov: { he: 'גוט יום טוב!', en: '' },
  seeYouYomTov: { he: 'נתראה אחרי החג', en: 'See you after Yom Tov' },
  // parent gate / area
  holdForGrownUps: { he: 'הורים: לחצו והחזיקו', en: 'Grown-ups: press and hold' },
  typeNumber: { he: 'הקלידו את המספר', en: 'Type this number' },
  wrongTryAgain: { he: 'לא נכון', en: 'Not quite. Try again.' },
  gateLocked: { he: 'נסו שוב בעוד דקה', en: 'Try again in a minute' },
  parentArea: { he: 'אזור הורים', en: 'Parent area' },
  signOut: { he: 'התנתקות', en: 'Sign out' },
  signOutNote: { he: '', en: 'Signs out on this device and clears everything this app keeps here (including missions not yet sent).' },
  language: { he: 'שפה', en: 'Language' },
  langHeEn: { he: 'עברית + English', en: 'Hebrew first' },
  langEnHe: { he: 'English + עברית', en: 'English first' },
  langHe: { he: 'עברית בלבד', en: 'Hebrew only' },
  soundOnOff: { he: 'קול פועל', en: 'Sound on by default' },
  officialSite: { he: 'tzivoshashem.com', en: 'Open tzivoshashem.com to fix a mistake (un-tick or lower a number)' },
  sheetsApp: { he: '', en: 'Paper sheets app: connect, disconnect or delete the account' },
  lastErrorTitle: { he: '', en: 'Last problem' },
  noErrors: { he: '', en: 'No problems so far.' },
  shabbosNote: {
    he: '',
    en: 'The Shabbos and Yom Tov screen is a courtesy, not a halachic safeguard. Times use a representative city for this device’s time zone, with 30 minutes extra at each end (90 minutes when the time zone is not one the app knows).',
  },
  privacyNote: {
    he: '',
    en: 'This is an unofficial helper, not run by Tzivos Hashem. It never removes a mark: mistakes are fixed on tzivoshashem.com. On this device it keeps only the last child, colours, sound and language settings and missions not yet sent.',
  },
  back: { he: 'חזרה', en: 'Back' },
  account: { he: '', en: 'Signed in as' },
} as const satisfies Record<string, Bilingual>;

export type StringKey = keyof typeof S;

const EN_ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'] as const;
const EN_TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'] as const;
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'] as const;
const HE_ONES = ['', 'אחת', 'שתיים', 'שלוש', 'ארבע', 'חמש', 'שש', 'שבע', 'שמונה', 'תשע'] as const;
const HE_TEENS = ['עשר', 'אחת עשרה', 'שתים עשרה', 'שלוש עשרה', 'ארבע עשרה', 'חמש עשרה', 'שש עשרה', 'שבע עשרה', 'שמונה עשרה', 'תשע עשרה'] as const;
const HE_TENS = ['', '', 'עשרים', 'שלושים', 'ארבעים', 'חמישים', 'שישים', 'שבעים', 'שמונים', 'תשעים'] as const;

/** 10..99 in words, for the parent gate (design §9.1). */
export function numberWords(n: number, lang: 'he' | 'en'): string {
  if (!Number.isInteger(n) || n < 10 || n > 99) throw new RangeError(`numberWords: ${n}`);
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  if (lang === 'en') {
    if (tens === 1) return EN_TEENS[ones] ?? '';
    return ones ? `${EN_TENS[tens]}-${EN_ONES[ones]}` : (EN_TENS[tens] ?? '');
  }
  if (tens === 1) return HE_TEENS[ones] ?? '';
  return ones ? `${HE_TENS[tens]} ו${HE_ONES[ones]}` : (HE_TENS[tens] ?? '');
}
