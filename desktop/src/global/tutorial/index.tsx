// Tutorial video: offered once on a person's first login, and always behind the "?" button in the top bar.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apiFetch } from "../../api/client";
import { Dialog } from "../../components/Dialog";
import { useLocale, useText, type Language } from "../../i18n/locale";
import { preferenceKey, usePreferences, type Preferences } from "../../i18n/preferences";
import { useAuthStore } from "../../shell/auth-store";
import { Icon } from "../../shell/icons";
import posterChinese from "./poster-zh.jpg";
import posterEnglish from "./poster-en.jpg";
import posterMalay from "./poster-ms.jpg";
import videoChinese from "./tutorial-zh.mp4";
import videoEnglish from "./tutorial-en.mp4";
import videoMalay from "./tutorial-ms.mp4";
import "./tutorial.css";

const videos: Record<Language, { file: string; poster: string }> = {
  en: { file: videoEnglish, poster: posterEnglish },
  "zh-Hans": { file: videoChinese, poster: posterChinese },
  ms: { file: videoMalay, poster: posterMalay },
};

export default function Tutorial() {
  const t = useText();
  const language = useLocale((state) => state.language);
  const userId = useAuthStore((state) => state.user?.id);
  const cache = useQueryClient();
  const { data: preferences } = usePreferences();
  // Only an explicit false: a server that does not know this setting yet must not open the video on every login.
  const firstLogin = preferences?.tutorial_seen === false;
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const { mutate: rememberSeen } = useMutation({
    mutationFn: () => apiFetch<Preferences>("/me/preferences", { method: "PATCH", body: { tutorial_seen: true } }),
    onSuccess: (saved) => cache.setQueryData(preferenceKey(userId), saved),
  });

  useEffect(() => {
    if (firstLogin) setOpen(true);
  }, [firstLogin]);
  useEffect(() => { setStarted(false); setFailed(false); }, [open, language]);

  const close = useCallback(() => {
    setOpen(false);
    if (firstLogin) rememberSeen();
  }, [firstLogin, rememberSeen]);

  function play() {
    setStarted(true);
    // Rejected when the file cannot load (onError shows the message) or when the dialog closes first.
    player.current?.play()?.catch(() => {});
  }

  const video = videos[language] ?? videos.en;
  return (
    <>
      <button className="icon-button" type="button" onClick={() => setOpen(true)}
        aria-label={t("Watch the tutorial")} data-tooltip={t("Watch the tutorial")}>
        <Icon name="help" size={17} />
      </button>
      {createPortal(
        <Dialog open={open} title={t(firstLogin ? "Welcome! See how the app works" : "How the app works")} onClose={close} testId="tutorial"
          footer={<button type="button" className="button button-primary" onClick={close}>{t(firstLogin ? "Start using the app" : "Close")}</button>}>
          <div className="tutorial-frame">
            {/* preload="none": nothing is downloaded until the person presses play. */}
            <video key={video.file} ref={player} src={video.file} poster={video.poster} controls={started} playsInline preload="none"
              aria-label={t("Tutorial video")} onError={() => setFailed(true)} />
            {started ? null : (
              <button type="button" className="tutorial-play" onClick={play} aria-label={t("Play the video")}><Icon name="play" size={30} /></button>
            )}
          </div>
          {failed ? <p className="error-text" role="alert">{t("The video could not be loaded. Check your connection and try again.")}</p>
            : <p className="small muted">{t("About 2 minutes, no sound needed. Watch it again any time with the ? button at the top.")}</p>}
        </Dialog>,
        document.body,
      )}
    </>
  );
}
