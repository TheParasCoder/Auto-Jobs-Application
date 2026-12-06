import { foldKey } from '../text/fold';

export interface Country {
  /** ISO 3166-1 alpha-2, upper case. */
  code: string;
  /** Common English short name. */
  name: string;
}

// ISO 3166-1: `CODE Name`, one entry per `;`. Data only.
const COUNTRY_DATA = `
AD Andorra;AE United Arab Emirates;AF Afghanistan;AG Antigua and Barbuda;AI Anguilla;AL Albania;AM Armenia;AO Angola;
AQ Antarctica;AR Argentina;AS American Samoa;AT Austria;AU Australia;AW Aruba;AX Åland Islands;AZ Azerbaijan;
BA Bosnia and Herzegovina;BB Barbados;BD Bangladesh;BE Belgium;BF Burkina Faso;BG Bulgaria;BH Bahrain;BI Burundi;
BJ Benin;BL Saint Barthélemy;BM Bermuda;BN Brunei;BO Bolivia;BQ Caribbean Netherlands;BR Brazil;BS Bahamas;BT Bhutan;
BV Bouvet Island;BW Botswana;BY Belarus;BZ Belize;CA Canada;CC Cocos (Keeling) Islands;CD DR Congo;
CF Central African Republic;CG Republic of the Congo;CH Switzerland;CI Côte d'Ivoire;CK Cook Islands;CL Chile;
CM Cameroon;CN China;CO Colombia;CR Costa Rica;CU Cuba;CV Cape Verde;CW Curaçao;CX Christmas Island;CY Cyprus;
CZ Czechia;DE Germany;DJ Djibouti;DK Denmark;DM Dominica;DO Dominican Republic;DZ Algeria;EC Ecuador;EE Estonia;
EG Egypt;EH Western Sahara;ER Eritrea;ES Spain;ET Ethiopia;FI Finland;FJ Fiji;FK Falkland Islands;FM Micronesia;
FO Faroe Islands;FR France;GA Gabon;GB United Kingdom;GD Grenada;GE Georgia;GF French Guiana;GG Guernsey;GH Ghana;
GI Gibraltar;GL Greenland;GM Gambia;GN Guinea;GP Guadeloupe;GQ Equatorial Guinea;GR Greece;
GS South Georgia and the South Sandwich Islands;GT Guatemala;GU Guam;GW Guinea-Bissau;GY Guyana;HK Hong Kong;
HM Heard Island and McDonald Islands;HN Honduras;HR Croatia;HT Haiti;HU Hungary;ID Indonesia;IE Ireland;IL Israel;
IM Isle of Man;IN India;IO British Indian Ocean Territory;IQ Iraq;IR Iran;IS Iceland;IT Italy;JE Jersey;JM Jamaica;
JO Jordan;JP Japan;KE Kenya;KG Kyrgyzstan;KH Cambodia;KI Kiribati;KM Comoros;KN Saint Kitts and Nevis;KP North Korea;
KR South Korea;KW Kuwait;KY Cayman Islands;KZ Kazakhstan;LA Laos;LB Lebanon;LC Saint Lucia;LI Liechtenstein;
LK Sri Lanka;LR Liberia;LS Lesotho;LT Lithuania;LU Luxembourg;LV Latvia;LY Libya;MA Morocco;MC Monaco;MD Moldova;
ME Montenegro;MF Saint Martin;MG Madagascar;MH Marshall Islands;MK North Macedonia;ML Mali;MM Myanmar;MN Mongolia;
MO Macao;MP Northern Mariana Islands;MQ Martinique;MR Mauritania;MS Montserrat;MT Malta;MU Mauritius;MV Maldives;
MW Malawi;MX Mexico;MY Malaysia;MZ Mozambique;NA Namibia;NC New Caledonia;NE Niger;NF Norfolk Island;NG Nigeria;
NI Nicaragua;NL Netherlands;NO Norway;NP Nepal;NR Nauru;NU Niue;NZ New Zealand;OM Oman;PA Panama;PE Peru;
PF French Polynesia;PG Papua New Guinea;PH Philippines;PK Pakistan;PL Poland;PM Saint Pierre and Miquelon;
PN Pitcairn Islands;PR Puerto Rico;PS Palestine;PT Portugal;PW Palau;PY Paraguay;QA Qatar;RE Réunion;RO Romania;
RS Serbia;RU Russia;RW Rwanda;SA Saudi Arabia;SB Solomon Islands;SC Seychelles;SD Sudan;SE Sweden;SG Singapore;
SH Saint Helena;SI Slovenia;SJ Svalbard and Jan Mayen;SK Slovakia;SL Sierra Leone;SM San Marino;SN Senegal;
SO Somalia;SR Suriname;SS South Sudan;ST São Tomé and Príncipe;SV El Salvador;SX Sint Maarten;SY Syria;SZ Eswatini;
TC Turks and Caicos Islands;TD Chad;TF French Southern Territories;TG Togo;TH Thailand;TJ Tajikistan;TK Tokelau;
TL Timor-Leste;TM Turkmenistan;TN Tunisia;TO Tonga;TR Turkey;TT Trinidad and Tobago;TV Tuvalu;TW Taiwan;TZ Tanzania;
UA Ukraine;UG Uganda;UM United States Minor Outlying Islands;US United States;UY Uruguay;UZ Uzbekistan;
VA Vatican City;VC Saint Vincent and the Grenadines;VE Venezuela;VG British Virgin Islands;VI U.S. Virgin Islands;
VN Vietnam;VU Vanuatu;WF Wallis and Futuna;WS Samoa;YE Yemen;YT Mayotte;ZA South Africa;ZM Zambia;ZW Zimbabwe
`;

// Other names people write. Keys are matched after `foldKey` (case, accents and dots ignored).
const ALIAS_DATA: Readonly<Record<string, readonly string[]>> = {
  AE: ['UAE', 'Emirates', 'The United Arab Emirates'],
  US: ['USA', 'US', 'United States of America', 'America', 'The United States'],
  GB: [
    'UK',
    'Great Britain',
    'Britain',
    'England',
    'Scotland',
    'Wales',
    'Northern Ireland',
    'The United Kingdom',
  ],
  SA: ['KSA', 'Kingdom of Saudi Arabia', 'Saudi'],
  IN: ['Bharat', 'Republic of India'],
  KR: ['Korea', 'Republic of Korea'],
  KP: ['DPRK'],
  RU: ['Russian Federation'],
  IR: ['Islamic Republic of Iran'],
  SY: ['Syrian Arab Republic'],
  VN: ['Viet Nam'],
  LA: ['Lao PDR'],
  CZ: ['Czech Republic'],
  TR: ['Türkiye'],
  CD: ['Democratic Republic of the Congo', 'DRC', 'Congo-Kinshasa'],
  CG: ['Congo', 'Congo-Brazzaville'],
  CI: ['Ivory Coast'],
  CV: ['Cabo Verde'],
  SZ: ['Swaziland'],
  MK: ['Macedonia'],
  MM: ['Burma'],
  TL: ['East Timor'],
  PS: ['Palestinian Territories', 'State of Palestine'],
  VA: ['Holy See', 'Vatican'],
  BN: ['Brunei Darussalam'],
  TZ: ['United Republic of Tanzania'],
  MD: ['Republic of Moldova'],
  NL: ['Holland', 'The Netherlands'],
  BS: ['The Bahamas'],
  GM: ['The Gambia'],
  HK: ['Hong Kong SAR'],
  MO: ['Macau'],
  CN: ['PRC', "People's Republic of China", 'Mainland China'],
  DE: ['Deutschland'],
  ES: ['España'],
  BR: ['Brasil'],
  PH: ['The Philippines'],
  IE: ['Republic of Ireland', 'Eire'],
  FM: ['Federated States of Micronesia'],
  BO: ['Plurinational State of Bolivia'],
  VE: ['Bolivarian Republic of Venezuela'],
};

/** Every ISO 3166-1 country, sorted by code. */
export const COUNTRIES: readonly Country[] = COUNTRY_DATA.split(';')
  .map((entry) => entry.trim())
  .filter((entry) => entry !== '')
  .map((entry) => ({ code: entry.slice(0, 2), name: entry.slice(3) }));

const BY_CODE: ReadonlyMap<string, Country> = new Map(COUNTRIES.map((country) => [country.code, country]));

function buildNameIndex(): Map<string, string> {
  const index = new Map<string, string>();
  for (const country of COUNTRIES) index.set(foldKey(country.name), country.code);
  for (const [code, aliases] of Object.entries(ALIAS_DATA)) {
    for (const alias of aliases) index.set(foldKey(alias), code);
  }
  return index;
}
const BY_NAME: ReadonlyMap<string, string> = buildNameIndex();

/** True for an upper-case ISO 3166-1 alpha-2 code in the table. */
export function isCountryCode(code: string): boolean {
  return BY_CODE.has(code);
}

/** English name of a country code; the code itself when unknown. */
export function countryName(code: string): string {
  return BY_CODE.get(code)?.name ?? code;
}

/**
 * Resolves a country written as a name or common alias ("UAE", "U.A.E.", "United Arab Emirates",
 * "India") or as an upper-case alpha-2 code ("AE"). Null when the whole text is not one country.
 */
export function countryCodeOf(text: string): string | null {
  const trimmed = text.trim();
  if (/^[A-Z]{2}$/.test(trimmed) && BY_CODE.has(trimmed)) return trimmed;
  return BY_NAME.get(foldKey(trimmed)) ?? null;
}

/** Name/alias lookup only (no alpha-2 codes): used while parsing free text. */
export function countryCodeOfName(key: string): string | null {
  return BY_NAME.get(key) ?? null;
}
