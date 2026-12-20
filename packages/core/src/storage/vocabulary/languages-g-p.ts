/**
 * Storage-name tokens for languages he through pt.
 *
 * The table invariants (real spellings, one purpose per word, folded
 * comparison, and the download purpose) are documented in `media-tokens.ts`.
 */
import type { LanguageTable } from "./types.js";

export const LANGUAGES_G_P: LanguageTable = {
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
};
