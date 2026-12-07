export function createAbout(target: EventTarget, panel: { hidden: boolean }): { dispose(): void } {
  function onKeyDown(raw: Event): void {
    const event = raw as KeyboardEvent;
    if (event.key !== '?' || event.repeat) return;
    event.preventDefault();
    panel.hidden = !panel.hidden;
  }
  target.addEventListener('keydown', onKeyDown);
  return { dispose() { target.removeEventListener('keydown', onKeyDown); } };
}