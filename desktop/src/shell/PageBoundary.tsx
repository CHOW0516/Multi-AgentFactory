// Keeps the menu when one page breaks, so the person can still go anywhere else.
// The usual cause is a page file that did not download: the connection dropped, or a deploy replaced it.
// The browser does not ask for such a file again until the window is loaded again, so that is done once by itself.
import { Component, type ReactNode } from "react";
import { ErrorState } from "../components/QueryState";
import { translate } from "../i18n/locale";

const RELOADED_AT = "page-reloaded-at";
const RELOAD_AGAIN_AFTER_MS = 60_000;

const isMissingFile = (error: unknown) => error instanceof Error
  && /dynamically imported module|importing a module script failed|unable to preload css/i.test(error.message);

/** True when the window was not already loaded again for this a moment ago, so it never keeps reloading. */
function mayReload(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED_AT)) < RELOAD_AGAIN_AFTER_MS) return false;
    sessionStorage.setItem(RELOADED_AT, String(Date.now()));
    return true;
  } catch {
    return false; // Without storage it cannot be known, so the person decides with the Retry button.
  }
}

interface Props {
  /** The open page. Another page starts without the error of the last one. */
  page: string;
  children: ReactNode;
  reload?: () => void;
}

export class PageBoundary extends Component<Props, { failed: boolean; page: string }> {
  state = { failed: false, page: this.props.page };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps({ page }: Props, state: { page: string }) {
    return page === state.page ? null : { failed: false, page };
  }

  componentDidCatch(error: unknown) {
    if (isMissingFile(error) && mayReload()) this.reload();
  }

  reload = () => (this.props.reload ?? (() => window.location.reload()))();

  render() {
    if (!this.state.failed) return this.props.children;
    return <ErrorState error={new Error(translate("The page could not be loaded. Try loading the application again."))} onRetry={this.reload} />;
  }
}
