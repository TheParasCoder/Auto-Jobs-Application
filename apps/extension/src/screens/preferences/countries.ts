// Country and currency choices. The code list is plain ISO 3166-1 data; the names come from the
// browser (`Intl.DisplayNames`), so nothing here knows about any particular market.
import type { SelectOption } from '../../components';

const COUNTRY_CODES: readonly string[] = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT ' +
  'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
  'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');

function displayNames(type: 'region' | 'currency', locale?: string): Intl.DisplayNames | null {
  try {
    return new Intl.DisplayNames(locale === undefined ? undefined : [locale], { type, fallback: 'none' });
  } catch {
    return null;
  }
}

function nameOf(names: Intl.DisplayNames | null, code: string): string | null {
  try {
    return names?.of(code) ?? null;
  } catch {
    return null;
  }
}

/** "United Arab Emirates" for "AE"; the code itself when the browser has no name for it. */
export function countryName(code: string, locale?: string): string {
  return nameOf(displayNames('region', locale), code) ?? code;
}

/** "Dubai, United Arab Emirates" / "United Arab Emirates". */
export function placeName(place: { country: string; city?: string | null | undefined }): string {
  const country = countryName(place.country);
  return place.city === null || place.city === undefined || place.city === ''
    ? country
    : `${place.city}, ${country}`;
}

let cachedCountryOptions: SelectOption[] | null = null;

/** Every country, sorted by its name in the browser language. The code is always visible. */
export function countryOptions(): readonly SelectOption[] {
  if (cachedCountryOptions === null) {
    const names = displayNames('region');
    cachedCountryOptions = COUNTRY_CODES.map((code) => ({
      value: code,
      label: `${nameOf(names, code) ?? code} (${code})`,
    })).sort((a, b) => a.label.localeCompare(b.label));
  }
  return cachedCountryOptions;
}

export const CURRENCY_CODE = /^[A-Z]{3}$/;

/** "United Arab Emirates Dirham" for "AED"; null when the browser does not know the code. */
export function currencyName(code: string, locale?: string): string | null {
  if (!CURRENCY_CODE.test(code)) return null;
  const name = nameOf(displayNames('currency', locale), code);
  return name === null || name === code ? null : name;
}

/** Countries most job seekers here pick, offered first. Plain ISO codes. */
export const COMMON_COUNTRIES: readonly string[] = [
  'AE',
  'IN',
  'SA',
  'QA',
  'KW',
  'OM',
  'BH',
  'GB',
  'US',
  'CA',
  'AU',
  'SG',
  'DE',
];

/** The usual currency of a country, to fill the salary row with a sensible first choice. */
export const CURRENCY_OF_COUNTRY: Readonly<Record<string, string>> = {
  AE: 'AED',
  IN: 'INR',
  SA: 'SAR',
  QA: 'QAR',
  KW: 'KWD',
  OM: 'OMR',
  BH: 'BHD',
  GB: 'GBP',
  US: 'USD',
  CA: 'CAD',
  AU: 'AUD',
  SG: 'SGD',
  DE: 'EUR',
  PK: 'PKR',
  BD: 'BDT',
  NP: 'NPR',
  LK: 'LKR',
  PH: 'PHP',
  EG: 'EGP',
};

/** Currencies offered in the salary row; any other three-letter code works under More options. */
export const COMMON_CURRENCIES: readonly string[] = [
  'AED',
  'INR',
  'SAR',
  'QAR',
  'KWD',
  'OMR',
  'BHD',
  'USD',
  'GBP',
  'EUR',
];

let cachedCommonFirst: SelectOption[] | null = null;

/** The common countries first, a divider, then every other country. */
export function countryOptionsCommonFirst(): readonly SelectOption[] {
  if (cachedCommonFirst === null) {
    const all = countryOptions();
    const common = COMMON_COUNTRIES.map((code) => all.find((option) => option.value === code)).filter(
      (option): option is SelectOption => option !== undefined,
    );
    const rest = all.filter((option) => !COMMON_COUNTRIES.includes(option.value));
    cachedCommonFirst = [
      ...common.map((option) => ({ ...option, label: countryName(option.value) })),
      { value: '-', label: '──────────', disabled: true },
      ...rest,
    ];
  }
  return cachedCommonFirst;
}
