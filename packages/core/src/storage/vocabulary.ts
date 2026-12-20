/**
 * What people call a folder, in the languages a homelab actually uses.
 *
 * This file is **data**. The rule that reads it lives in `hints.ts`, and the
 * specs import these constants, so a word cannot be added in one place and
 * forgotten in the other. One block per language, one token per line, because
 * that is how it is reviewed: someone who speaks the language reads the block,
 * not the code.
 *
 * Four properties are deliberate.
 *
 * - **Real spellings, not translations.** `Filmerna`, `nedladdning`, `herunterladen`
 *   are words a person types when they name a share; a machine translation would
 *   produce a word nobody uses. Plurals and the compound spellings that show up
 *   in folder names are included, because that is what a share is called.
 * - **One purpose per word within a language.** A language that used one word
 *   for two libraries would make every folder of that name a coin flip, so the
 *   invariant test refuses the duplicate instead of ranking it.
 * - **Tokens are compared folded, never as written.** `hints.ts` applies NFC,
 *   then NFKD, drops combining marks, folds the letters NFKD cannot break up
 *   (`LETTER_FOLD`), then case-folds. So `Música` matches `Musica` and `Müzik`
 *   matches `Muzik`, from a single spelling in this table.
 * - **`download` is a purpose too.** The download root is a path a person
 *   configures, so its folder names are suggested like a library's.
 *
 * Cross-language repetition is expected: `film` is a word in a dozen languages
 * and each block lists it, because a block is read on its own.
 */
import type { StoragePurpose } from "./types.js";

/** One token per line, grouped by language, because that is how it is reviewed. */
export const MEDIA_TOKENS: Readonly<Record<string, Readonly<Record<StoragePurpose, readonly string[]>>>> = {
  // Arabic
  ar: {
    music: [
      "أغاني",
      "أغنية",
      "ألبومات",
      "موسيقى",
    ],
    movie: [
      "أفلام",
      "سينما",
      "فيديو",
      "فيلم",
    ],
    tv: [
      "برامج",
      "تلفزيون",
      "مسلسل",
      "مسلسلات",
    ],
    download: [
      "تحميل",
      "تحميلات",
      "تنزيل",
      "تنزيلات",
    ],
  },

  // Czech
  cs: {
    music: [
      "alba",
      "album",
      "audio",
      "hudba",
      "píseň",
      "písně",
    ],
    movie: [
      "film",
      "filmy",
      "kino",
      "videa",
      "video",
    ],
    tv: [
      "pořady",
      "seriál",
      "seriály",
      "televize",
    ],
    download: [
      "neúplné",
      "příchozí",
      "stahování",
      "stažené",
      "stáhnout",
    ],
  },

  // Danish
  da: {
    music: [
      "album",
      "lyd",
      "musik",
      "sang",
      "sange",
      "spilleliste",
    ],
    movie: [
      "bio",
      "biograf",
      "film",
      "filmene",
    ],
    tv: [
      "programmer",
      "serie",
      "serien",
      "serier",
      "tv",
      "tvserier",
    ],
    download: [
      "download",
      "downloads",
      "færdig",
      "færdige",
      "hentet",
      "indkommende",
    ],
  },

  // German
  de: {
    music: [
      "alben",
      "album",
      "audio",
      "lied",
      "lieder",
      "musik",
      "musiksammlung",
    ],
    movie: [
      "film",
      "filme",
      "filmen",
      "kino",
      "spielfilme",
      "video",
      "videos",
    ],
    tv: [
      "fernsehen",
      "sendung",
      "sendungen",
      "serie",
      "serien",
      "tvserien",
    ],
    download: [
      "download",
      "downloads",
      "eingehend",
      "heruntergeladen",
      "herunterladen",
      "unvollständig",
    ],
  },

  // Greek
  el: {
    music: [
      "ήχος",
      "δίσκοι",
      "μουσική",
      "τραγούδι",
      "τραγούδια",
    ],
    movie: [
      "βίντεο",
      "σινεμά",
      "ταινία",
      "ταινίες",
    ],
    tv: [
      "εκπομπές",
      "προγράμματα",
      "σειρά",
      "σειρές",
      "τηλεόραση",
    ],
    download: [
      "ελλιπή",
      "κατεβασμένα",
      "λήψεις",
      "λήψη",
    ],
  },

  // English
  en: {
    music: [
      "album",
      "albums",
      "audio",
      "music",
      "songs",
      "soundtrack",
      "soundtracks",
      "tunes",
    ],
    movie: [
      "cinema",
      "film",
      "films",
      "flick",
      "flicks",
      "movie",
      "movies",
      "video",
      "videos",
    ],
    tv: [
      "episodes",
      "series",
      "show",
      "shows",
      "sitcom",
      "sitcoms",
      "telly",
      "tv",
    ],
    download: [
      "complete",
      "completed",
      "download",
      "downloads",
      "dump",
      "dumping",
      "incoming",
      "incomplete",
      "temp",
      "tmp",
      "transfers",
    ],
  },

  // Spanish
  es: {
    music: [
      "audio",
      "canciones",
      "canción",
      "música",
      "álbum",
    ],
    movie: [
      "cine",
      "largometrajes",
      "pelicula",
      "pelis",
      "películas",
      "video",
      "videos",
    ],
    tv: [
      "programas",
      "serie",
      "series",
      "telenovelas",
      "televisión",
    ],
    download: [
      "descarga",
      "descargado",
      "descargados",
      "descargas",
      "incompletos",
    ],
  },

  // Finnish
  fi: {
    music: [
      "albumit",
      "kappale",
      "kappaleet",
      "musiikki",
      "soittolista",
      "ääni",
    ],
    movie: [
      "elokuva",
      "elokuvat",
      "filmi",
      "filmit",
      "leffa",
      "leffat",
    ],
    tv: [
      "ohjelmat",
      "sarja",
      "sarjat",
      "sarjoja",
      "televisio",
      "tv",
    ],
    download: [
      "ladattu",
      "lataukset",
      "lataus",
      "saapuvat",
      "valmiit",
      "valmis",
    ],
  },

  // French
  fr: {
    music: [
      "album",
      "albums",
      "audio",
      "chanson",
      "chansons",
      "musique",
      "playlist",
    ],
    movie: [
      "cinéma",
      "film",
      "films",
      "vidéo",
      "vidéos",
    ],
    tv: [
      "série",
      "séries",
      "tv",
      "télévision",
      "émissions",
    ],
    download: [
      "incomplets",
      "terminés",
      "téléchargement",
      "téléchargements",
    ],
  },

  // Hebrew
  he: {
    music: [
      "אלבומים",
      "מוזיקה",
      "שיר",
      "שירים",
    ],
    movie: [
      "וידאו",
      "סרט",
      "סרטים",
      "קולנוע",
    ],
    tv: [
      "טלוויזיה",
      "סדרה",
      "סדרות",
      "תוכניות",
    ],
    download: [
      "הורד",
      "הורדה",
      "הורדות",
    ],
  },

  // Hindi
  hi: {
    // Devanagari matras are combining marks, so the fold drops them: `फ़िल्में`
    // and `फिल्म` both compare as `फलम`. Both spellings stay because both are
    // written on real shares.
    music: [
      "एल्बम",
      "गाने",
      "गीत",
      "संगीत",
    ],
    movie: [
      "फ़िल्में",
      "फिल्म",
      "वीडियो",
      "सिनेमा",
    ],
    tv: [
      "टीवी",
      "धारावाहिक",
      "शो",
      "सीरीज़",
    ],
    download: [
      "अपूर्ण",
      "डाउनलोड",
      "डाउनलोड्स",
    ],
  },

  // Hungarian
  hu: {
    music: [
      "album",
      "albumok",
      "dal",
      "dalok",
      "hang",
      "zene",
    ],
    movie: [
      "film",
      "filmek",
      "mozi",
      "videó",
      "videók",
    ],
    tv: [
      "sorozat",
      "sorozatok",
      "televízió",
      "tévé",
      "tévéműsorok",
    ],
    download: [
      "befejezett",
      "bejövő",
      "letöltve",
      "letöltés",
      "letöltések",
    ],
  },

  // Italian
  it: {
    music: [
      "album",
      "audio",
      "canzone",
      "canzoni",
      "musica",
      "playlist",
    ],
    movie: [
      "cinema",
      "film",
      "lungometraggi",
      "video",
    ],
    tv: [
      "fiction",
      "programmi",
      "serie",
      "telefilm",
      "televisione",
    ],
    download: [
      "completati",
      "download",
      "downloads",
      "incompleti",
      "scaricati",
      "scaricato",
    ],
  },

  // Japanese
  ja: {
    music: [
      "アルバム",
      "サウンドトラック",
      "ミュージック",
      "楽曲",
      "音楽",
    ],
    movie: [
      "シネマ",
      "ビデオ",
      "ムービー",
      "映画",
    ],
    tv: [
      "シリーズ",
      "テレビ",
      "ドラマ",
      "番組",
    ],
    download: [
      "ダウンロード",
      "未完了",
    ],
  },

  // Korean
  ko: {
    music: [
      "노래",
      "뮤직",
      "앨범",
      "음악",
    ],
    movie: [
      "무비",
      "비디오",
      "영화",
    ],
    tv: [
      "드라마",
      "시리즈",
      "티비",
      "프로그램",
    ],
    download: [
      "다운",
      "다운로드",
      "미완료",
    ],
  },

  // Dutch
  nl: {
    music: [
      "afspeellijst",
      "album",
      "albums",
      "audio",
      "lied",
      "liedjes",
      "muziek",
    ],
    movie: [
      "bioscoop",
      "film",
      "filmen",
      "films",
      "video",
      "videos",
    ],
    tv: [
      "serie",
      "series",
      "televisie",
      "tv",
      "uitzendingen",
    ],
    download: [
      "download",
      "downloads",
      "gedownload",
      "inkomend",
      "voltooid",
    ],
  },

  // Norwegian
  no: {
    music: [
      "album",
      "lyd",
      "musikk",
      "sang",
      "sanger",
      "spilleliste",
    ],
    movie: [
      "bio",
      "film",
      "filmen",
      "filmer",
      "kino",
    ],
    tv: [
      "programmer",
      "serie",
      "serien",
      "serier",
      "tv",
      "tvserier",
    ],
    download: [
      "fullført",
      "fullførte",
      "innkommende",
      "nedlastet",
      "nedlasting",
      "nedlastinger",
    ],
  },

  // Polish
  pl: {
    music: [
      "album",
      "albumy",
      "audio",
      "muzyka",
      "piosenka",
      "piosenki",
    ],
    movie: [
      "film",
      "filmy",
      "kino",
      "wideo",
    ],
    tv: [
      "programy",
      "serial",
      "seriale",
      "telewizja",
    ],
    download: [
      "niekompletne",
      "pobierania",
      "pobieranie",
      "pobrane",
      "pobrano",
    ],
  },

  // Portuguese
  pt: {
    music: [
      "audio",
      "canção",
      "canções",
      "música",
      "playlist",
      "álbum",
    ],
    movie: [
      "cinema",
      "filme",
      "filmes",
      "vídeo",
      "vídeos",
    ],
    tv: [
      "novela",
      "novelas",
      "programas",
      "série",
      "séries",
      "televisão",
    ],
    download: [
      "descarregado",
      "descarregados",
      "incompletos",
      "transferências",
    ],
  },

  // Romanian
  ro: {
    music: [
      "album",
      "albume",
      "audio",
      "melodii",
      "muzică",
      "piese",
    ],
    movie: [
      "cinema",
      "film",
      "filme",
      "video",
    ],
    tv: [
      "emisiuni",
      "programe",
      "serial",
      "seriale",
      "televiziune",
    ],
    download: [
      "descărcare",
      "descărcate",
      "descărcări",
      "incomplete",
    ],
  },

  // Russian
  ru: {
    music: [
      "альбом",
      "альбомы",
      "аудио",
      "музыка",
      "песни",
      "песня",
    ],
    movie: [
      "видео",
      "кино",
      "фильм",
      "фильмы",
    ],
    tv: [
      "передачи",
      "сериал",
      "сериалы",
      "телевидение",
      "шоу",
    ],
    download: [
      "загружено",
      "загрузка",
      "загрузки",
      "неполные",
      "скачанные",
      "скачано",
    ],
  },

  // Slovak
  sk: {
    music: [
      "album",
      "albumy",
      "audio",
      "hudba",
      "pieseň",
      "piesne",
    ],
    movie: [
      "film",
      "filmy",
      "kino",
      "video",
      "videá",
    ],
    tv: [
      "programy",
      "seriál",
      "seriály",
      "televízia",
    ],
    download: [
      "neúplné",
      "prichádzajúce",
      "stiahnuté",
      "stiahnuť",
      "sťahovanie",
    ],
  },

  // Swedish
  sv: {
    music: [
      "album",
      "ljud",
      "låt",
      "låtar",
      "musik",
      "spellista",
      "spellistor",
    ],
    movie: [
      "bio",
      "biofilm",
      "film",
      "filmen",
      "filmer",
      "filmerna",
    ],
    tv: [
      "program",
      "serie",
      "serien",
      "serier",
      "serierna",
      "tv",
      "tvserier",
    ],
    download: [
      "inkommande",
      "nedladdat",
      "nedladdning",
      "nedladdningar",
      "slutförd",
      "slutförda",
    ],
  },

  // Thai
  th: {
    music: [
      "ดนตรี",
      "อัลบั้ม",
      "เพลง",
    ],
    movie: [
      "ภาพยนตร์",
      "หนัง",
    ],
    tv: [
      "ซีรีส์",
      "รายการ",
      "ละคร",
    ],
    download: [
      "ดาวน์โหลด",
      "ไม่สมบูรณ์",
    ],
  },

  // Turkish
  tr: {
    music: [
      "albüm",
      "albümler",
      "müzik",
      "ses",
      "şarkı",
      "şarkılar",
    ],
    movie: [
      "film",
      "filmler",
      "sinema",
      "video",
      "videolar",
    ],
    tv: [
      "dizi",
      "diziler",
      "programlar",
      "televizyon",
    ],
    download: [
      "indirilen",
      "indirilenler",
      "indirme",
      "indirmeler",
      "tamamlanmamış",
    ],
  },

  // Ukrainian
  uk: {
    music: [
      "альбом",
      "альбоми",
      "аудіо",
      "музика",
      "пісня",
      "пісні",
    ],
    movie: [
      "відео",
      "кіно",
      "фільм",
      "фільми",
    ],
    tv: [
      "передачі",
      "серіал",
      "серіали",
      "телебачення",
      "шоу",
    ],
    download: [
      "завантаження",
      "завантажено",
      "завантажені",
      "неповні",
    ],
  },

  // Chinese
  zh: {
    music: [
      "专辑",
      "專輯",
      "歌曲",
      "音乐",
      "音樂",
    ],
    movie: [
      "影片",
      "电影",
      "電影",
    ],
    tv: [
      "剧集",
      "劇集",
      "电视",
      "电视剧",
      "電視",
      "電視劇",
    ],
    download: [
      "下載",
      "下载",
      "未完成",
    ],
  },
};

/**
 * Letters NFKD does not decompose; without this `Música` and `Musik` drift
 * apart. Applied per character before case folding, so `Ø` and `ø` both land on
 * the same `o`.
 */
export const LETTER_FOLD: Readonly<Record<string, string>> = {
  ß: "ss",
  ø: "o",
  æ: "ae",
  œ: "oe",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ı: "i",
};
