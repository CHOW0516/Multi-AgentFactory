// What CSS cannot do for a press: Enter and Space never reach :active, and a ring has to outlive the click.
// One listener for the whole app, and nothing runs between clicks.
export function startPressFeedback() {
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  document.addEventListener("click", (event) => {
    if (still?.matches || !(event.target instanceof Element)) return;
    // Where dialogs come from (theme/travel.css). A key press has no pointer place, so use the control's middle.
    const pressed = event.target.getBoundingClientRect();
    const [pressX, pressY] = event.detail === 0
      ? [pressed.left + pressed.width / 2, pressed.top + pressed.height / 2] : [event.clientX, event.clientY];
    document.documentElement.style.setProperty("--press-x", `${pressX}px`);
    document.documentElement.style.setProperty("--press-y", `${pressY}px`);
    const control = event.target.closest<HTMLElement>(".button, .icon-button, .tab, .triage-tab, .segment-pill, .assistant-pill, .stage-tab");
    if (!control?.animate || control.matches(":disabled")) return;
    if (event.detail === 0) control.animate({ scale: [1, 0.94, 1.02, 1] }, { duration: 300, easing: "ease-out" });
    if (control.matches(".button-primary, .button-danger")) {
      const { offsetWidth: width, offsetHeight: height } = control;
      control.animate({ opacity: [0.7, 0], scale: ["1", `${1 + 16 / width} ${1 + 16 / height}`] },
        { duration: 480, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)", pseudoElement: "::after" });
    }
  }, { capture: true, passive: true });
}
