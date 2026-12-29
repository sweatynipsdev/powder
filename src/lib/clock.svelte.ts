// The current time, ticking, so "now" on screen stays now while the app sits open.

export const clock = $state({ now: Date.now() });

const tick = () => (clock.now = Date.now());
setInterval(tick, 30_000);
// Phones pause timers in the background: catch up as soon as the app is back.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') tick();
});
