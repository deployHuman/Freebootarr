/**
 * Storage-name tokens for languages ar through fr.
 *
 * The table invariants (real spellings, one purpose per word, folded
 * comparison, and the download purpose) are documented in `media-tokens.ts`.
 */
import type { LanguageTable } from "./types.js";

export const LANGUAGES_A_F: LanguageTable = {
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
};
