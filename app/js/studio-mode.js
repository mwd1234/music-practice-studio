// Only the embedded Mac beta opts in. Safari on a Mac still uses the normal
// browser experience and the desktop launcher's shared scanner and library.
export const macBeta = !!globalThis.document?.querySelector?.('meta[name="studio-beta"][content="mac"]');
// Only the gateway inserts this marker. A regular hosted page stays browser-only.
export const paired = globalThis.location?.protocol === 'https:'
  && !!globalThis.document?.querySelector?.('meta[name="piano-library"][content="paired"]');
export const savedHere = paired ? 'Saved on your laptop' : macBeta ? 'Saved in the Mac beta' : 'Shared on this computer';
export const macMicPermission = 'Allow Music Practice Studio in System Settings → Privacy & Security → Microphone, then try again.';
export const macMicUnavailable = 'Microphone unavailable. Check the input device in System Settings → Sound.';
