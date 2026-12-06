import { foldKey } from '../text/fold';

export interface City {
  name: string;
  region: string | null;
  /** ISO 3166-1 alpha-2. */
  country: string;
  aliases: readonly string[];
}

export interface Region {
  name: string;
  country: string;
  /** Postal abbreviation where one is in common use (US states). */
  code: string | null;
}

// `Name|Region|CC|alias,alias` per line. When one name exists in several countries the first line
// is the default. Data only: add lines, no code changes needed.
const CITY_DATA = `
Dubai|Dubai|AE|dxb
Abu Dhabi|Abu Dhabi|AE|abudhabi,auh
Sharjah|Sharjah|AE|
Ajman|Ajman|AE|
Ras Al Khaimah|Ras Al Khaimah|AE|rak,ras al-khaimah,ras al khaima
Fujairah|Fujairah|AE|al fujairah
Umm Al Quwain|Umm Al Quwain|AE|umm al-quwain,uaq
Al Ain|Abu Dhabi|AE|
Bengaluru|Karnataka|IN|bangalore,bengalooru
Mumbai|Maharashtra|IN|bombay
New Delhi|Delhi|IN|delhi,delhi ncr,ncr
Pune|Maharashtra|IN|poona
Hyderabad|Telangana|IN|
Secunderabad|Telangana|IN|
Chennai|Tamil Nadu|IN|madras
Kolkata|West Bengal|IN|calcutta
Ahmedabad|Gujarat|IN|ahmadabad
Gurugram|Haryana|IN|gurgaon
Noida|Uttar Pradesh|IN|
Greater Noida|Uttar Pradesh|IN|
Ghaziabad|Uttar Pradesh|IN|
Faridabad|Haryana|IN|
Jaipur|Rajasthan|IN|
Jodhpur|Rajasthan|IN|
Udaipur|Rajasthan|IN|
Kochi|Kerala|IN|cochin,ernakulam
Thiruvananthapuram|Kerala|IN|trivandrum
Kozhikode|Kerala|IN|calicut
Coimbatore|Tamil Nadu|IN|
Madurai|Tamil Nadu|IN|
Tiruchirappalli|Tamil Nadu|IN|trichy
Chandigarh|Chandigarh|IN|
Mohali|Punjab|IN|
Ludhiana|Punjab|IN|
Amritsar|Punjab|IN|
Indore|Madhya Pradesh|IN|
Bhopal|Madhya Pradesh|IN|
Lucknow|Uttar Pradesh|IN|
Kanpur|Uttar Pradesh|IN|
Varanasi|Uttar Pradesh|IN|banaras,benares
Agra|Uttar Pradesh|IN|
Nagpur|Maharashtra|IN|
Nashik|Maharashtra|IN|nasik
Thane|Maharashtra|IN|
Navi Mumbai|Maharashtra|IN|
Aurangabad|Maharashtra|IN|
Surat|Gujarat|IN|
Vadodara|Gujarat|IN|baroda
Rajkot|Gujarat|IN|
Bhubaneswar|Odisha|IN|bhubaneshwar
Visakhapatnam|Andhra Pradesh|IN|vizag,vishakhapatnam
Vijayawada|Andhra Pradesh|IN|
Mysuru|Karnataka|IN|mysore
Mangaluru|Karnataka|IN|mangalore
Hubballi|Karnataka|IN|hubli
Patna|Bihar|IN|
Ranchi|Jharkhand|IN|
Jamshedpur|Jharkhand|IN|
Raipur|Chhattisgarh|IN|
Guwahati|Assam|IN|gauhati
Dehradun|Uttarakhand|IN|
Panaji|Goa|IN|panjim
Srinagar|Jammu and Kashmir|IN|
Riyadh|Riyadh|SA|
Jeddah|Makkah|SA|jiddah
Dammam|Eastern Province|SA|
Al Khobar|Eastern Province|SA|khobar
Doha|Doha|QA|
Kuwait City|Al Asimah|KW|
Manama|Capital|BH|
Muscat|Muscat|OM|
Amman|Amman|JO|
Beirut|Beirut|LB|
Cairo|Cairo|EG|
Tel Aviv|Tel Aviv|IL|tel aviv-yafo
Istanbul|Istanbul|TR|
Ankara|Ankara|TR|
London|England|GB|
Manchester|England|GB|
Birmingham|England|GB|
Leeds|England|GB|
Bristol|England|GB|
Cambridge|England|GB|
Edinburgh|Scotland|GB|
Glasgow|Scotland|GB|
Cardiff|Wales|GB|
Belfast|Northern Ireland|GB|
Dublin|Leinster|IE|
New York|New York|US|new york city,nyc
San Francisco|California|US|
Los Angeles|California|US|
San Diego|California|US|
San Jose|California|US|
Mountain View|California|US|
Palo Alto|California|US|
Sunnyvale|California|US|
Seattle|Washington|US|
Redmond|Washington|US|
Boston|Massachusetts|US|
Chicago|Illinois|US|
Austin|Texas|US|
Dallas|Texas|US|
Houston|Texas|US|
Atlanta|Georgia|US|
Denver|Colorado|US|
Washington|District of Columbia|US|washington dc
Miami|Florida|US|
Philadelphia|Pennsylvania|US|
Pittsburgh|Pennsylvania|US|
Phoenix|Arizona|US|
Portland|Oregon|US|
Indianapolis|Indiana|US|
Raleigh|North Carolina|US|
Minneapolis|Minnesota|US|
Detroit|Michigan|US|
Salt Lake City|Utah|US|
Toronto|Ontario|CA|
Ottawa|Ontario|CA|
Vancouver|British Columbia|CA|
Montreal|Quebec|CA|
Calgary|Alberta|CA|
Mexico City|Mexico City|MX|ciudad de mexico,cdmx
São Paulo|São Paulo|BR|
Rio de Janeiro|Rio de Janeiro|BR|
Buenos Aires|Buenos Aires|AR|
Bogotá|Bogotá|CO|
Santiago|Santiago|CL|
Lima|Lima|PE|
Singapore|Singapore|SG|
Hong Kong|Hong Kong|HK|
Tokyo|Tokyo|JP|
Osaka|Osaka|JP|
Seoul|Seoul|KR|
Beijing|Beijing|CN|peking
Shanghai|Shanghai|CN|
Shenzhen|Guangdong|CN|
Taipei|Taipei|TW|
Bangkok|Bangkok|TH|
Kuala Lumpur|Kuala Lumpur|MY|
Jakarta|Jakarta|ID|
Manila|Metro Manila|PH|
Ho Chi Minh City|Ho Chi Minh|VN|saigon
Hanoi|Hanoi|VN|
Dhaka|Dhaka|BD|
Colombo|Western Province|LK|
Kathmandu|Bagmati|NP|
Karachi|Sindh|PK|
Lahore|Punjab|PK|
Islamabad|Islamabad|PK|
Hyderabad|Sindh|PK|
Sydney|New South Wales|AU|
Melbourne|Victoria|AU|
Brisbane|Queensland|AU|
Perth|Western Australia|AU|
Auckland|Auckland|NZ|
Wellington|Wellington|NZ|
Berlin|Berlin|DE|
Munich|Bavaria|DE|munchen,muenchen
Hamburg|Hamburg|DE|
Frankfurt|Hesse|DE|frankfurt am main
Paris|Île-de-France|FR|
Amsterdam|North Holland|NL|
Rotterdam|South Holland|NL|
Brussels|Brussels|BE|bruxelles
Zurich|Zurich|CH|
Geneva|Geneva|CH|geneve
Vienna|Vienna|AT|wien
Madrid|Madrid|ES|
Barcelona|Catalonia|ES|
Lisbon|Lisbon|PT|lisboa
Rome|Lazio|IT|roma
Milan|Lombardy|IT|milano
Stockholm|Stockholm|SE|
Copenhagen|Capital Region|DK|
Oslo|Oslo|NO|
Helsinki|Uusimaa|FI|
Warsaw|Masovia|PL|warszawa
Prague|Prague|CZ|praha
Budapest|Budapest|HU|
Bucharest|Bucharest|RO|
Athens|Attica|GR|
Tallinn|Harju|EE|
Riga|Riga|LV|
Vilnius|Vilnius|LT|
Moscow|Moscow|RU|
Kyiv|Kyiv|UA|kiev
Lagos|Lagos|NG|
Nairobi|Nairobi|KE|
Johannesburg|Gauteng|ZA|
Cape Town|Western Cape|ZA|
Casablanca|Casablanca-Settat|MA|
Accra|Greater Accra|GH|
Addis Ababa|Addis Ababa|ET|
`;

// `Name|CC|code` per line: first-level regions people write in addresses.
const REGION_DATA = `
Andhra Pradesh|IN|
Arunachal Pradesh|IN|
Assam|IN|
Bihar|IN|
Chhattisgarh|IN|
Goa|IN|
Gujarat|IN|
Haryana|IN|
Himachal Pradesh|IN|
Jharkhand|IN|
Karnataka|IN|
Kerala|IN|
Madhya Pradesh|IN|
Maharashtra|IN|
Manipur|IN|
Meghalaya|IN|
Mizoram|IN|
Nagaland|IN|
Odisha|IN|
Punjab|IN|
Rajasthan|IN|
Sikkim|IN|
Tamil Nadu|IN|
Telangana|IN|
Tripura|IN|
Uttar Pradesh|IN|
Uttarakhand|IN|
West Bengal|IN|
Delhi|IN|
Jammu and Kashmir|IN|
Ladakh|IN|
Puducherry|IN|
Alabama|US|AL
Alaska|US|AK
Arizona|US|AZ
Arkansas|US|AR
California|US|CA
Colorado|US|CO
Connecticut|US|CT
Delaware|US|DE
District of Columbia|US|DC
Florida|US|FL
Georgia|US|GA
Hawaii|US|HI
Idaho|US|ID
Illinois|US|IL
Indiana|US|IN
Iowa|US|IA
Kansas|US|KS
Kentucky|US|KY
Louisiana|US|LA
Maine|US|ME
Maryland|US|MD
Massachusetts|US|MA
Michigan|US|MI
Minnesota|US|MN
Mississippi|US|MS
Missouri|US|MO
Montana|US|MT
Nebraska|US|NE
Nevada|US|NV
New Hampshire|US|NH
New Jersey|US|NJ
New Mexico|US|NM
New York|US|NY
North Carolina|US|NC
North Dakota|US|ND
Ohio|US|OH
Oklahoma|US|OK
Oregon|US|OR
Pennsylvania|US|PA
Rhode Island|US|RI
South Carolina|US|SC
South Dakota|US|SD
Tennessee|US|TN
Texas|US|TX
Utah|US|UT
Vermont|US|VT
Virginia|US|VA
Washington|US|WA
West Virginia|US|WV
Wisconsin|US|WI
Wyoming|US|WY
Ontario|CA|
Quebec|CA|
British Columbia|CA|
Alberta|CA|
New South Wales|AU|
Victoria|AU|
Queensland|AU|
Western Australia|AU|
`;

function lines(data: string): string[][] {
  return data
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => line.split('|'));
}

/** City gazetteer: the United Arab Emirates and India in depth, plus major cities elsewhere. */
export const CITIES: readonly City[] = lines(CITY_DATA).map(
  ([name = '', region = '', country = '', aliases = '']) => ({
    name,
    region: region === '' ? null : region,
    country,
    aliases: aliases === '' ? [] : aliases.split(','),
  }),
);

export const REGIONS: readonly Region[] = lines(REGION_DATA).map(([name = '', country = '', code = '']) => ({
  name,
  country,
  code: code === '' ? null : code,
}));

function buildCityIndex(): Map<string, City[]> {
  const index = new Map<string, City[]>();
  for (const city of CITIES) {
    for (const name of [city.name, ...city.aliases]) {
      const key = foldKey(name);
      const bucket = index.get(key);
      if (bucket === undefined) index.set(key, [city]);
      else if (!bucket.includes(city)) bucket.push(city);
    }
  }
  return index;
}

function buildRegionIndex(): Map<string, Region[]> {
  const index = new Map<string, Region[]>();
  for (const region of REGIONS) {
    const key = foldKey(region.name);
    const bucket = index.get(key);
    if (bucket === undefined) index.set(key, [region]);
    else bucket.push(region);
  }
  return index;
}

const CITY_INDEX: ReadonlyMap<string, readonly City[]> = buildCityIndex();
const REGION_INDEX: ReadonlyMap<string, readonly Region[]> = buildRegionIndex();
const US_STATE_BY_CODE: ReadonlyMap<string, Region> = new Map(
  REGIONS.filter((region) => region.country === 'US' && region.code !== null).map((region) => [
    region.code ?? '',
    region,
  ]),
);

/** Gazetteer entries for a `foldKey`ed city name or alias (default entry first). */
export function citiesByKey(key: string): readonly City[] {
  return CITY_INDEX.get(key) ?? [];
}

export function regionsByKey(key: string): readonly Region[] {
  return REGION_INDEX.get(key) ?? [];
}

export function usStateByCode(code: string): Region | undefined {
  return US_STATE_BY_CODE.get(code);
}

/**
 * Comparison key of a city: the gazetteer's canonical name when it knows the city (so "Bangalore"
 * equals "Bengaluru"), otherwise the folded text.
 */
export function canonicalCityKey(city: string, country: string | null): string {
  const key = foldKey(city);
  const entries = citiesByKey(key);
  const entry = (country === null ? undefined : entries.find((c) => c.country === country)) ?? entries[0];
  if (entry === undefined || (country !== null && entry.country !== country)) return key;
  return foldKey(entry.name);
}
