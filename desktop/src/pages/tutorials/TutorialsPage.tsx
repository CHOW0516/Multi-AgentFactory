import { useRef, useState } from "react";
import { PageHeader } from "../../components/PageHeader";
import { useLocale, useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";
import { StepGuides } from "./StepGuides";
import { tutorials, type Tutorial } from "./tutorials";
import "./tutorials.css";

export function TutorialsPage() {
  const language = useLocale((state) => state.language);
  return (
    <div className="stack">
      <PageHeader title="Tutorials" subtitle="Choose what you want to do, or watch the video." />
      <StepGuides />
      {/* The key starts the player again when the app language, and so the video, changes. */}
      {tutorials.map((tutorial) => <TutorialCard key={`${tutorial.title} ${language}`} tutorial={tutorial} />)}
    </div>
  );
}

function TutorialCard({ tutorial }: { tutorial: Tutorial }) {
  const t = useText();
  const language = useLocale((state) => state.language);
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const files = tutorial.files[language];

  function play() {
    setStarted(true);
    player.current?.focus();
    // Rejected when the file cannot load (onError shows the message) or when the page is left first.
    player.current?.play()?.catch(() => {});
  }

  return (
    <section className="card stack tutorial-card" aria-label={t(tutorial.title)}>
      <div>
        <h2 className="section-title">{t(tutorial.title)}</h2>
        <p className="small muted">{t(tutorial.description)}</p>
      </div>
      <div className="tutorial-frame">
        {/* preload="none": nothing is downloaded until the person presses play. */}
        <video ref={player} src={files.video} poster={files.poster} controls={started} playsInline preload="none" tabIndex={-1}
          aria-label={t(tutorial.title)} onError={() => setFailed(true)} />
        {started ? null : (
          <button type="button" className="tutorial-play" onClick={play} aria-label={t("Play the video")}><Icon name="play" size={30} /></button>
        )}
      </div>
      {failed ? <p className="error-text" role="alert">{t("The video could not be loaded. Check your connection and try again.")}</p> : null}
    </section>
  );
}
