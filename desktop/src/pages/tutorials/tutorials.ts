// The videos on the Tutorials page, in order.
// To update a video: replace its files in this folder and keep the names. To add one: add its files and an entry here.
import type { Language } from "../../i18n/locale";
import orderPosterChinese from "./poster-zh.jpg";
import orderPosterEnglish from "./poster-en.jpg";
import orderPosterMalay from "./poster-ms.jpg";
import orderVideoChinese from "./tutorial-zh.mp4";
import orderVideoEnglish from "./tutorial-en.mp4";
import orderVideoMalay from "./tutorial-ms.mp4";

export interface Tutorial {
  title: string;
  description: string;
  files: Record<Language, { video: string; poster: string }>;
}

export const tutorials: Tutorial[] = [
  {
    title: "How the app works",
    description: "Follow one order from the customer's PO to production. About 2 minutes, with voice and captions.",
    files: {
      en: { video: orderVideoEnglish, poster: orderPosterEnglish },
      "zh-Hans": { video: orderVideoChinese, poster: orderPosterChinese },
      ms: { video: orderVideoMalay, poster: orderPosterMalay },
    },
  },
];
