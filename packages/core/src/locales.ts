/**
 * Region and language vocabularies for the settings validators and pickers.
 *
 * Sources: Debian iso-codes ISO 3166-1 alpha-2 and ISO 639-2 alpha-2 tables,
 * plus TMDB `/configuration/countries` and `/configuration/primary_translations`
 * (docs fetched 2026-12-16). TMDB still publishes historical country codes and
 * its own translation tags; the union is deliberate so the validator accepts every
 * value TMDB itself answers for without accepting arbitrary free text.
 */

export interface LocaleOption {
  readonly code: string;
  readonly name: string;
}

export const DEFAULT_LANGUAGE_TAG = "en-US";

/** Uppercase ISO 3166-1 alpha-2 plus the historical codes TMDB still lists. */
export const REGION_PATTERN = /^[A-Z]{2}$/;

const REGION_DATA: readonly (readonly [string, string])[] = Object.freeze([
  ["AD", "Andorra"],
  ["AE", "United Arab Emirates"],
  ["AF", "Afghanistan"],
  ["AG", "Antigua and Barbuda"],
  ["AI", "Anguilla"],
  ["AL", "Albania"],
  ["AM", "Armenia"],
  ["AN", "Netherlands Antilles"],
  ["AO", "Angola"],
  ["AQ", "Antarctica"],
  ["AR", "Argentina"],
  ["AS", "American Samoa"],
  ["AT", "Austria"],
  ["AU", "Australia"],
  ["AW", "Aruba"],
  ["AX", "Åland Islands"],
  ["AZ", "Azerbaijan"],
  ["BA", "Bosnia and Herzegovina"],
  ["BB", "Barbados"],
  ["BD", "Bangladesh"],
  ["BE", "Belgium"],
  ["BF", "Burkina Faso"],
  ["BG", "Bulgaria"],
  ["BH", "Bahrain"],
  ["BI", "Burundi"],
  ["BJ", "Benin"],
  ["BL", "Saint Barthélemy"],
  ["BM", "Bermuda"],
  ["BN", "Brunei Darussalam"],
  ["BO", "Bolivia, Plurinational State of"],
  ["BQ", "Bonaire, Sint Eustatius and Saba"],
  ["BR", "Brazil"],
  ["BS", "Bahamas"],
  ["BT", "Bhutan"],
  ["BU", "Burma"],
  ["BV", "Bouvet Island"],
  ["BW", "Botswana"],
  ["BY", "Belarus"],
  ["BZ", "Belize"],
  ["CA", "Canada"],
  ["CC", "Cocos (Keeling) Islands"],
  ["CD", "Congo, The Democratic Republic of the"],
  ["CF", "Central African Republic"],
  ["CG", "Congo"],
  ["CH", "Switzerland"],
  ["CI", "Côte d'Ivoire"],
  ["CK", "Cook Islands"],
  ["CL", "Chile"],
  ["CM", "Cameroon"],
  ["CN", "China"],
  ["CO", "Colombia"],
  ["CR", "Costa Rica"],
  ["CS", "Serbia and Montenegro"],
  ["CU", "Cuba"],
  ["CV", "Cabo Verde"],
  ["CW", "Curaçao"],
  ["CX", "Christmas Island"],
  ["CY", "Cyprus"],
  ["CZ", "Czechia"],
  ["DE", "Germany"],
  ["DJ", "Djibouti"],
  ["DK", "Denmark"],
  ["DM", "Dominica"],
  ["DO", "Dominican Republic"],
  ["DZ", "Algeria"],
  ["EC", "Ecuador"],
  ["EE", "Estonia"],
  ["EG", "Egypt"],
  ["EH", "Western Sahara"],
  ["ER", "Eritrea"],
  ["ES", "Spain"],
  ["ET", "Ethiopia"],
  ["FI", "Finland"],
  ["FJ", "Fiji"],
  ["FK", "Falkland Islands (Malvinas)"],
  ["FM", "Micronesia, Federated States of"],
  ["FO", "Faroe Islands"],
  ["FR", "France"],
  ["GA", "Gabon"],
  ["GB", "United Kingdom"],
  ["GD", "Grenada"],
  ["GE", "Georgia"],
  ["GF", "French Guiana"],
  ["GG", "Guernsey"],
  ["GH", "Ghana"],
  ["GI", "Gibraltar"],
  ["GL", "Greenland"],
  ["GM", "Gambia"],
  ["GN", "Guinea"],
  ["GP", "Guadeloupe"],
  ["GQ", "Equatorial Guinea"],
  ["GR", "Greece"],
  ["GS", "South Georgia and the South Sandwich Islands"],
  ["GT", "Guatemala"],
  ["GU", "Guam"],
  ["GW", "Guinea-Bissau"],
  ["GY", "Guyana"],
  ["HK", "Hong Kong"],
  ["HM", "Heard Island and McDonald Islands"],
  ["HN", "Honduras"],
  ["HR", "Croatia"],
  ["HT", "Haiti"],
  ["HU", "Hungary"],
  ["ID", "Indonesia"],
  ["IE", "Ireland"],
  ["IL", "Israel"],
  ["IM", "Isle of Man"],
  ["IN", "India"],
  ["IO", "British Indian Ocean Territory"],
  ["IQ", "Iraq"],
  ["IR", "Iran, Islamic Republic of"],
  ["IS", "Iceland"],
  ["IT", "Italy"],
  ["JE", "Jersey"],
  ["JM", "Jamaica"],
  ["JO", "Jordan"],
  ["JP", "Japan"],
  ["KE", "Kenya"],
  ["KG", "Kyrgyzstan"],
  ["KH", "Cambodia"],
  ["KI", "Kiribati"],
  ["KM", "Comoros"],
  ["KN", "Saint Kitts and Nevis"],
  ["KP", "Korea, Democratic People's Republic of"],
  ["KR", "Korea, Republic of"],
  ["KW", "Kuwait"],
  ["KY", "Cayman Islands"],
  ["KZ", "Kazakhstan"],
  ["LA", "Lao People's Democratic Republic"],
  ["LB", "Lebanon"],
  ["LC", "Saint Lucia"],
  ["LI", "Liechtenstein"],
  ["LK", "Sri Lanka"],
  ["LR", "Liberia"],
  ["LS", "Lesotho"],
  ["LT", "Lithuania"],
  ["LU", "Luxembourg"],
  ["LV", "Latvia"],
  ["LY", "Libya"],
  ["MA", "Morocco"],
  ["MC", "Monaco"],
  ["MD", "Moldova, Republic of"],
  ["ME", "Montenegro"],
  ["MF", "Saint Martin (French part)"],
  ["MG", "Madagascar"],
  ["MH", "Marshall Islands"],
  ["MK", "North Macedonia"],
  ["ML", "Mali"],
  ["MM", "Myanmar"],
  ["MN", "Mongolia"],
  ["MO", "Macao"],
  ["MP", "Northern Mariana Islands"],
  ["MQ", "Martinique"],
  ["MR", "Mauritania"],
  ["MS", "Montserrat"],
  ["MT", "Malta"],
  ["MU", "Mauritius"],
  ["MV", "Maldives"],
  ["MW", "Malawi"],
  ["MX", "Mexico"],
  ["MY", "Malaysia"],
  ["MZ", "Mozambique"],
  ["NA", "Namibia"],
  ["NC", "New Caledonia"],
  ["NE", "Niger"],
  ["NF", "Norfolk Island"],
  ["NG", "Nigeria"],
  ["NI", "Nicaragua"],
  ["NL", "Netherlands"],
  ["NO", "Norway"],
  ["NP", "Nepal"],
  ["NR", "Nauru"],
  ["NU", "Niue"],
  ["NZ", "New Zealand"],
  ["OM", "Oman"],
  ["PA", "Panama"],
  ["PE", "Peru"],
  ["PF", "French Polynesia"],
  ["PG", "Papua New Guinea"],
  ["PH", "Philippines"],
  ["PK", "Pakistan"],
  ["PL", "Poland"],
  ["PM", "Saint Pierre and Miquelon"],
  ["PN", "Pitcairn"],
  ["PR", "Puerto Rico"],
  ["PS", "Palestine, State of"],
  ["PT", "Portugal"],
  ["PW", "Palau"],
  ["PY", "Paraguay"],
  ["QA", "Qatar"],
  ["RE", "Réunion"],
  ["RO", "Romania"],
  ["RS", "Serbia"],
  ["RU", "Russian Federation"],
  ["RW", "Rwanda"],
  ["SA", "Saudi Arabia"],
  ["SB", "Solomon Islands"],
  ["SC", "Seychelles"],
  ["SD", "Sudan"],
  ["SE", "Sweden"],
  ["SG", "Singapore"],
  ["SH", "Saint Helena, Ascension and Tristan da Cunha"],
  ["SI", "Slovenia"],
  ["SJ", "Svalbard and Jan Mayen"],
  ["SK", "Slovakia"],
  ["SL", "Sierra Leone"],
  ["SM", "San Marino"],
  ["SN", "Senegal"],
  ["SO", "Somalia"],
  ["SR", "Suriname"],
  ["SS", "South Sudan"],
  ["ST", "Sao Tome and Principe"],
  ["SU", "Soviet Union"],
  ["SV", "El Salvador"],
  ["SX", "Sint Maarten (Dutch part)"],
  ["SY", "Syrian Arab Republic"],
  ["SZ", "Eswatini"],
  ["TC", "Turks and Caicos Islands"],
  ["TD", "Chad"],
  ["TF", "French Southern Territories"],
  ["TG", "Togo"],
  ["TH", "Thailand"],
  ["TJ", "Tajikistan"],
  ["TK", "Tokelau"],
  ["TL", "Timor-Leste"],
  ["TM", "Turkmenistan"],
  ["TN", "Tunisia"],
  ["TO", "Tonga"],
  ["TP", "East Timor"],
  ["TR", "Türkiye"],
  ["TT", "Trinidad and Tobago"],
  ["TV", "Tuvalu"],
  ["TW", "Taiwan, Province of China"],
  ["TZ", "Tanzania, United Republic of"],
  ["UA", "Ukraine"],
  ["UG", "Uganda"],
  ["UM", "United States Minor Outlying Islands"],
  ["US", "United States"],
  ["UY", "Uruguay"],
  ["UZ", "Uzbekistan"],
  ["VA", "Holy See (Vatican City State)"],
  ["VC", "Saint Vincent and the Grenadines"],
  ["VE", "Venezuela, Bolivarian Republic of"],
  ["VG", "Virgin Islands, British"],
  ["VI", "Virgin Islands, U.S."],
  ["VN", "Viet Nam"],
  ["VU", "Vanuatu"],
  ["WF", "Wallis and Futuna"],
  ["WS", "Samoa"],
  ["XC", "Czechoslovakia"],
  ["XG", "East Germany"],
  ["XI", "Northern Ireland"],
  ["XK", "Kosovo"],
  ["YE", "Yemen"],
  ["YT", "Mayotte"],
  ["YU", "Yugoslavia"],
  ["ZA", "South Africa"],
  ["ZM", "Zambia"],
  ["ZR", "Zaire"],
  ["ZW", "Zimbabwe"],
]);

export const REGION_OPTIONS: readonly LocaleOption[] = Object.freeze(
  REGION_DATA.map(([code, name]) => ({ code, name })),
);

export const REGION_CODES: ReadonlySet<string> = new Set(REGION_OPTIONS.map(({ code }) => code));

/** TMDB `/configuration/primary_translations`: its officially supported IETF tags. */
export const PRIMARY_TRANSLATION_TAGS: readonly string[] = Object.freeze([
  "af-ZA", "ar-AE", "ar-SA", "be-BY", "bg-BG", "bn-BD", "ca-ES", "ch-GU",
  "cn-CN", "cs-CZ", "cy-GB", "da-DK", "de-AT", "de-CH", "de-DE", "el-GR",
  "en-AU", "en-CA", "en-GB", "en-IE", "en-NZ", "en-US", "eo-EO", "es-ES",
  "es-MX", "et-EE", "eu-ES", "fa-IR", "fi-FI", "fr-CA", "fr-FR", "ga-IE",
  "gd-GB", "gl-ES", "he-IL", "hi-IN", "hr-HR", "hu-HU", "id-ID", "it-IT",
  "ja-JP", "ka-GE", "kk-KZ", "kn-IN", "ko-KR", "ky-KG", "lt-LT", "lv-LV",
  "ml-IN", "mr-IN", "ms-MY", "ms-SG", "nb-NO", "nl-BE", "nl-NL", "no-NO",
  "pa-IN", "pl-PL", "pt-BR", "pt-PT", "ro-RO", "ru-RU", "si-LK", "sk-SK",
  "sl-SI", "sq-AL", "sr-RS", "sv-SE", "ta-IN", "te-IN", "th-TH", "tl-PH",
  "tr-TR", "uk-UA", "vi-VN", "zh-CN", "zh-HK", "zh-SG", "zh-TW", "zu-ZA",
]);

const PRIMARY_TRANSLATION_SET: ReadonlySet<string> = new Set(PRIMARY_TRANSLATION_TAGS);

/** ISO 639-1 base language codes (every entry that has an alpha-2 code). */
const LANGUAGE_DATA: readonly string[] = Object.freeze([
  "aa", "ab", "ae", "af", "ak", "am", "an", "ar", "as", "av", "ay", "az", "ba", "be", "bg", "bi",
  "bm", "bn", "bo", "br", "bs", "ca", "ce", "ch", "co", "cr", "cs", "cu", "cv", "cy", "da", "de",
  "dv", "dz", "ee", "el", "en", "eo", "es", "et", "eu", "fa", "ff", "fi", "fj", "fo", "fr", "fy",
  "ga", "gd", "gl", "gn", "gu", "gv", "ha", "he", "hi", "ho", "hr", "ht", "hu", "hy", "hz", "ia",
  "id", "ie", "ig", "ii", "ik", "io", "is", "it", "iu", "ja", "jv", "ka", "kg", "ki", "kj", "kk",
  "kl", "km", "kn", "ko", "kr", "ks", "ku", "kv", "kw", "ky", "la", "lb", "lg", "li", "ln", "lo",
  "lt", "lu", "lv", "mg", "mh", "mi", "mk", "ml", "mn", "mr", "ms", "mt", "my", "na", "nb", "nd",
  "ne", "ng", "nl", "nn", "no", "nr", "nv", "ny", "oc", "oj", "om", "or", "os", "pa", "pi", "pl",
  "ps", "pt", "qu", "rm", "rn", "ro", "ru", "rw", "sa", "sc", "sd", "se", "sg", "si", "sk", "sl",
  "sm", "sn", "so", "sq", "sr", "ss", "st", "su", "sv", "sw", "ta", "te", "tg", "th", "ti", "tk",
  "tl", "tn", "to", "tr", "ts", "tt", "tw", "ty", "ug", "uk", "ur", "uz", "ve", "vi", "vo", "wa",
  "wo", "xh", "yi", "yo", "za", "zh", "zu",
]);

export const LANGUAGE_CODES: ReadonlySet<string> = new Set(LANGUAGE_DATA);

/** TMDB accepts language[-region]; the region is optional in practice. */
export const LANGUAGE_TAG_PATTERN = /^[a-z]{2}(?:-[A-Z]{2})?$/;

export const INVALID_REGION_MESSAGE =
  "must be an uppercase ISO 3166-1 alpha-2 region code such as SE";

export const INVALID_LANGUAGE_MESSAGE =
  "must be a canonical language tag such as en-US or sv-SE";

/** A two-letter uppercase region from the published union; blank is handled by the spec. */
export function isValidRegion(value: string): boolean {
  return REGION_PATTERN.test(value) && REGION_CODES.has(value);
}

/** A canonical TMDB language tag: `xx`, `xx-YY`, or a TMDB primary translation tag. */
export function isValidLanguageTag(value: string): boolean {
  if (!LANGUAGE_TAG_PATTERN.test(value)) return false;
  if (PRIMARY_TRANSLATION_SET.has(value)) return true;
  const [language, region] = value.split("-");
  if (language === undefined || !LANGUAGE_CODES.has(language)) return false;
  return region === undefined || REGION_CODES.has(region);
}

function displayName(type: "region" | "language", code: string): string {
  try {
    const names = new Intl.DisplayNames(["en"], {
      type,
      fallback: "code",
      ...(type === "language" ? { languageDisplay: "standard" as const } : {}),
    });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

/** English label for a region code, used when a client has no localized name. */
export function regionName(code: string): string {
  return REGION_OPTIONS.find((option) => option.code === code)?.name ?? displayName("region", code);
}

/** English label for a language tag, matching the TMDB language picker. */
export function languageName(tag: string): string {
  return displayName("language", tag);
}

/** The language tags offered by the picker: TMDB primary translations, labelled. */
export const LANGUAGE_OPTIONS: readonly LocaleOption[] = Object.freeze(
  PRIMARY_TRANSLATION_TAGS.map((code) => ({ code, name: languageName(code) })).sort(
    (left, right) => left.name.localeCompare(right.name) || left.code.localeCompare(right.code),
  ),
);

