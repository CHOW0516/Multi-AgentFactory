import { Icon } from "../shell/icons";
import type { useFloorCamera } from "../pages/factory-floor/use-floor-camera";
import { useText } from "../i18n/locale";

export function CameraControls({ controls }: { controls: ReturnType<typeof useFloorCamera> }) {
  const t = useText();
  return <div className="floor-camera-controls floor-panel" role="group" aria-label={t("Camera controls")}>
    <button type="button" className="icon-button" aria-label={t("Zoom in")} data-tooltip={t("Zoom in")} onClick={() => controls.zoom(1.22)} disabled={controls.view.zoom >= 2.75}><Icon name="plus" /></button>
    <button type="button" className="icon-button" aria-label={t("Zoom out")} data-tooltip={t("Zoom out")} onClick={() => controls.zoom(1 / 1.22)} disabled={controls.view.zoom <= .58}><Icon name="minus" /></button>
    <span className="floor-camera-divider" />
    <button type="button" className="icon-button" aria-label={t("Rotate left")} data-tooltip={t("Rotate left")} onClick={() => controls.turn(-30)}><Icon name="rotate-left" /></button>
    <button type="button" className="icon-button" aria-label={t("Rotate right")} data-tooltip={t("Rotate right")} onClick={() => controls.turn(30)}><Icon name="rotate-right" /></button>
    <span className="floor-camera-divider" />
    <button type="button" className="icon-button" aria-label={t("Reset camera")} data-tooltip={t("Reset camera")} onClick={controls.reset}><Icon name="home" /></button>
  </div>;
}
