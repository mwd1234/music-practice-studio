// Only the embedded Mac beta opts in. Safari on a Mac still uses the normal
// browser experience and the desktop launcher's shared scanner and library.
export const macBeta = !!globalThis.document?.querySelector?.('meta[name="studio-beta"][content="mac"]');
export const savedHere = macBeta ? 'Saved in the Mac beta' : 'Shared on this computer';
export const macMicPermission = 'Allow Music Practice Studio in System Settings → Privacy & Security → Microphone, then try again.';
export const macMicUnavailable = 'Microphone unavailable. Check the input device in System Settings → Sound.';
