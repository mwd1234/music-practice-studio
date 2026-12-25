import { attachOnly, macBeta, online } from '../studio-mode.js';

// These are text-only labels in the bundled pages. Apply them before the
// instrument controllers create their dynamic labels and event handlers.
if (macBeta) {
  for (const node of document.querySelectorAll('[data-mac-beta]')) node.textContent = node.getAttribute('data-mac-beta');
}
if (online) {
  for (const node of document.querySelectorAll('[data-online]')) node.textContent = node.getAttribute('data-online');
}
if (attachOnly) {
  for (const node of document.querySelectorAll('[data-attach-only]')) node.textContent = node.getAttribute('data-attach-only');
}

/** @param {string} id @returns {any} */
export function $(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element;
}

/**
 * Build an SVG node. Text goes in as text, never as markup, so titles and marks from
 * imported files cannot inject anything.
 * @param {string} tag
 * @param {Record<string, string|number|null|undefined>} [attributes]
 * @param {...(Node|string|null|undefined|false)} children
 * @returns {SVGElement}
 */
export function svg(tag, attributes = {}, ...children) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) if (value !== null && value !== undefined) node.setAttribute(name, String(value));
  node.append(.../** @type {(Node|string)[]} */ (children.filter(Boolean)));
  return node;
}

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, any>} [properties]
 * @param {...(Node|string)} children
 */
export function html(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

export const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
