// The "?" button in the top bar: opens the Tutorials page.
import { Link } from "react-router-dom";
import { useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";

export default function TutorialButton() {
  const t = useText();
  return (
    <Link className="icon-button" to="/tutorials" aria-label={t("Watch the tutorial")} data-tooltip={t("Watch the tutorial")}>
      <Icon name="help" size={17} />
    </Link>
  );
}
