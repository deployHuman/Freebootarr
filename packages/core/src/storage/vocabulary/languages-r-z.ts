/**
 * Storage-name tokens for languages ro through zh.
 *
 * The table invariants (real spellings, one purpose per word, folded
 * comparison, and the download purpose) are documented in `media-tokens.ts`.
 */
import type { LanguageTable } from "./types.js";

export const LANGUAGES_R_Z: LanguageTable = {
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
