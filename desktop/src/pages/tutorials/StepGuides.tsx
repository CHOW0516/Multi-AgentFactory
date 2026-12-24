// "I want to…": pick a job, see its steps one by one, and go straight to the right page.
import { Link, useSearchParams } from "react-router-dom";
import { capabilityAllows, useRole } from "../../components/roles";
import { useGuide } from "../../global/guide/guide-store";
import { useText } from "../../i18n/locale";
import { useAuthStore } from "../../shell/auth-store";
import { GuideDrawing } from "./GuideDrawing";
import { guides, pingSteps } from "./guides";

export function StepGuides() {
  const t = useText();
  const role = useRole();
  const capabilities = useAuthStore((state) => state.capabilities);
  const startPing = useGuide((state) => state.start);
  const [searchParams, setSearchParams] = useSearchParams(); // in the URL, so Back returns to the same guide
  const allowed = guides.filter((guide) => capabilityAllows(role, capabilities, guide.capabilities));
  const guide = allowed.find((candidate) => candidate.key === searchParams.get("guide")) ?? allowed[0];
  if (!guide) return null;

  return (
    <section className="card step-guides" aria-label={t("Step-by-step guides")}>
      <nav aria-label={t("I want to…")}>
        <h2 className="section-title">{t("I want to…")}</h2>
        <ul>{allowed.map((choice) => (
          <li key={choice.key}>
            <button type="button" aria-current={choice === guide ? "true" : undefined}
              onClick={() => setSearchParams({ guide: choice.key }, { replace: true })}>{t(choice.title)}</button>
          </li>
        ))}</ul>
      </nav>
      <article aria-label={t(guide.title)}>
        <header>
          <div>
            <h2>{t(guide.title)}</h2>
            <button type="button" className="button button-primary" onClick={() => startPing({ title: guide.title, steps: pingSteps(guide) })}>
              {t("Show me where")}</button>
            <p className="small muted">{t("Ping goes with you and points at each button.")}</p>
          </div>
          <GuideDrawing picture={guide.picture} />
        </header>
        <ol>{guide.steps.map((step) => (
          <li key={step.text}>
            <p>{t(step.text)}</p>
            {step.shortcut ? <Link className="button" to={step.shortcut.path}>{t(step.shortcut.label)}</Link> : null}
          </li>
        ))}</ol>
      </article>
    </section>
  );
}
