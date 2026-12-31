// How Safari on iPhone and iPad treats this page's sound. Other browsers ignore it.
// "playback" is heard with the silent switch on, as in a music app, but Safari then
// refuses the microphone. So ask for both while one is open, and change back after.
let sound = false, microphone = false;

function apply(navigator) {
  const session = navigator?.audioSession;
  if (!session || !navigator.maxTouchPoints) return;
  try { session.type = microphone ? 'play-and-record' : sound ? 'playback' : 'auto'; }
  catch { /* Use the browser's default. */ }
}

/** The page is about to make sound. */
export function useSound(navigator = globalThis.navigator) {
  sound = true;
  apply(navigator);
}

/** Call with true before asking for the microphone and with false once it is closed.
 * @param {boolean} open */
export function useMicrophone(open, navigator = globalThis.navigator) {
  microphone = open;
  apply(navigator);
}
