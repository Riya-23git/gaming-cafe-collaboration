/** Client-side page change: start the 3D "warp" (styles.css .is-warping, InnerWorld3D speeds up). */
export function onPageTransitionStart() {
  document.documentElement.classList.add('is-warping');
  window.dispatchEvent(new Event('gcs-warp'));
}
