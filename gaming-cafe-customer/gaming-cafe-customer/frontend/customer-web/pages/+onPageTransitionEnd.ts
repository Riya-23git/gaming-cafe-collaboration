/** Client-side page change finished: the new page flies in (styles.css .page-warp). */
export function onPageTransitionEnd() {
  document.documentElement.classList.remove('is-warping');
}
