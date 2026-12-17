/* Runs in <head> before the page is drawn: if this browser tab has already played the opening loading screen
   (sessionStorage, set by src/components/Preloader.tsx), hide it so refreshes and typed URLs open straight away.
   sessionStorage belongs to one tab, so a new tab or window plays the loading screen again. */
try {
  if (sessionStorage.getItem('gcs_intro') === '1') document.documentElement.classList.add('intro-seen');
} catch (e) {
  /* storage blocked: just show the loading screen */
}
