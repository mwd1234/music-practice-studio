// Shrink a one-line title until it fits beside the header's buttons. Titles come
// from files people open, so an extremely long one can still end in an ellipsis.
const smallest = 24; // CSS pixels

/** @param {HTMLElement} title @param {Element} buttons
 * @returns {() => void} Call after changing the text. */
export function fitTitle(title, buttons) {
  function fit() {
    title.style.fontSize = '';
    const room = title.clientWidth, needed = title.scrollWidth;
    const size = parseFloat(getComputedStyle(title).fontSize);
    if (needed <= room || size <= smallest) return;
    title.style.fontSize = Math.max(smallest, Math.floor(size * room / needed)) + 'px';
  }
  addEventListener('resize', fit);
  document.fonts.addEventListener('loadingdone', fit);
  new ResizeObserver(fit).observe(buttons);
  return fit;
}
