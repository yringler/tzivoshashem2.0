/**
 * Representative city per IANA time zone, for the device-side Shabbos/Yom Tov lock (design §4.4). The MVP has no
 * parent-set location yet, so every city here is a default and the lock is padded 30 min at each end.
 */
export interface City {
  name: string;
  lat: number;
  lon: number;
  /** metres */
  elevation: number;
  tzid: string;
  /** Israel: one day of Yom Tov. */
  il: boolean;
}

const C = (name: string, lat: number, lon: number, elevation: number, tzid: string, il = false): City => ({ name, lat, lon, elevation, tzid, il });

export const CITIES: readonly City[] = [
  C('New York', 40.7128, -74.006, 10, 'America/New_York'),
  C('Detroit', 42.3314, -83.0458, 190, 'America/Detroit'),
  C('Toronto', 43.6532, -79.3832, 76, 'America/Toronto'),
  C('Montreal', 45.5017, -73.5673, 36, 'America/Montreal'),
  C('Chicago', 41.8781, -87.6298, 180, 'America/Chicago'),
  C('Denver', 39.7392, -104.9903, 1609, 'America/Denver'),
  C('Phoenix', 33.4484, -112.074, 331, 'America/Phoenix'),
  C('Los Angeles', 34.0522, -118.2437, 71, 'America/Los_Angeles'),
  C('Vancouver', 49.2827, -123.1207, 70, 'America/Vancouver'),
  C('Anchorage', 61.2181, -149.9003, 31, 'America/Anchorage'),
  C('Honolulu', 21.3069, -157.8583, 6, 'Pacific/Honolulu'),
  C('Halifax', 44.6488, -63.5752, 50, 'America/Halifax'),
  C('Mexico City', 19.4326, -99.1332, 2240, 'America/Mexico_City'),
  C('Panama', 8.9824, -79.5199, 10, 'America/Panama'),
  C('Bogota', 4.711, -74.0721, 2640, 'America/Bogota'),
  C('Lima', -12.0464, -77.0428, 154, 'America/Lima'),
  C('Caracas', 10.4806, -66.9036, 900, 'America/Caracas'),
  C('Santiago', -33.4489, -70.6693, 570, 'America/Santiago'),
  C('Buenos Aires', -34.6037, -58.3816, 25, 'America/Argentina/Buenos_Aires'),
  C('Montevideo', -34.9011, -56.1645, 43, 'America/Montevideo'),
  C('São Paulo', -23.5505, -46.6333, 760, 'America/Sao_Paulo'),
  C('London', 51.5074, -0.1278, 11, 'Europe/London'),
  C('Dublin', 53.3498, -6.2603, 20, 'Europe/Dublin'),
  C('Paris', 48.8566, 2.3522, 35, 'Europe/Paris'),
  C('Brussels', 50.8503, 4.3517, 13, 'Europe/Brussels'),
  C('Amsterdam', 52.3676, 4.9041, 0, 'Europe/Amsterdam'),
  C('Berlin', 52.52, 13.405, 34, 'Europe/Berlin'),
  C('Zurich', 47.3769, 8.5417, 408, 'Europe/Zurich'),
  C('Milan', 45.4642, 9.19, 120, 'Europe/Rome'),
  C('Vienna', 48.2082, 16.3738, 151, 'Europe/Vienna'),
  C('Prague', 50.0755, 14.4378, 235, 'Europe/Prague'),
  C('Budapest', 47.4979, 19.0402, 96, 'Europe/Budapest'),
  C('Warsaw', 52.2297, 21.0122, 100, 'Europe/Warsaw'),
  C('Madrid', 40.4168, -3.7038, 667, 'Europe/Madrid'),
  C('Rome', 41.9028, 12.4964, 21, 'Europe/Rome'),
  C('Athens', 37.9838, 23.7275, 70, 'Europe/Athens'),
  C('Istanbul', 41.0082, 28.9784, 39, 'Europe/Istanbul'),
  C('Kyiv', 50.4501, 30.5234, 179, 'Europe/Kyiv'),
  C('Kyiv', 50.4501, 30.5234, 179, 'Europe/Kiev'),
  C('Odesa', 46.4825, 30.7233, 40, 'Europe/Odessa'),
  C('Moscow', 55.7558, 37.6173, 156, 'Europe/Moscow'),
  C('Jerusalem', 31.778, 35.235, 754, 'Asia/Jerusalem', true),
  C('Jerusalem', 31.778, 35.235, 754, 'Asia/Tel_Aviv', true),
  C('Dubai', 25.2048, 55.2708, 5, 'Asia/Dubai'),
  C('Tbilisi', 41.7151, 44.8271, 490, 'Asia/Tbilisi'),
  C('Almaty', 43.222, 76.8512, 800, 'Asia/Almaty'),
  C('Mumbai', 19.076, 72.8777, 14, 'Asia/Kolkata'),
  C('Bangkok', 13.7563, 100.5018, 2, 'Asia/Bangkok'),
  C('Singapore', 1.3521, 103.8198, 15, 'Asia/Singapore'),
  C('Hong Kong', 22.3193, 114.1694, 10, 'Asia/Hong_Kong'),
  C('Shanghai', 31.2304, 121.4737, 4, 'Asia/Shanghai'),
  C('Tokyo', 35.6762, 139.6503, 40, 'Asia/Tokyo'),
  C('Perth', -31.9505, 115.8605, 31, 'Australia/Perth'),
  C('Melbourne', -37.8136, 144.9631, 31, 'Australia/Melbourne'),
  C('Sydney', -33.8688, 151.2093, 58, 'Australia/Sydney'),
  C('Auckland', -36.8485, 174.7633, 196, 'Pacific/Auckland'),
  C('Johannesburg', -26.2041, 28.0473, 1753, 'Africa/Johannesburg'),
  C('Casablanca', 33.5731, -7.5898, 27, 'Africa/Casablanca'),
];

const BY_TZ = new Map(CITIES.map((c) => [c.tzid, c] as const));

/** UTC offset of a zone at `at`, in minutes east of UTC (null for an invalid zone). */
export function tzOffsetMinutes(tzid: string, at: Date): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tzid, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(at);
    const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'));
    const off = Math.round((asUtc - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
    return Number.isFinite(off) ? off : null;
  } catch {
    return null;
  }
}

/**
 * The representative city for a zone. Unknown zone: its UTC offset as the longitude, New York's latitude
 * (docs/KIDS_APP_PLAN.md §3.7).
 */
export function cityForTz(tzid: string, at: Date = new Date()): City {
  const known = BY_TZ.get(tzid);
  if (known) return known;
  const off = tzid ? tzOffsetMinutes(tzid, at) : null;
  if (off === null) return { name: 'UTC', lat: 40.7128, lon: 0, elevation: 0, tzid: 'UTC', il: false };
  return { name: tzid, lat: 40.7128, lon: off / 4, elevation: 0, tzid, il: false };
}
