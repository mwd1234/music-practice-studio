import { $ } from './ui/dom.js';

const screens = {
  login: ['Sign in', 'Pick up your sheet music and practice history on any device.', 'Sign in'],
  join: ['Create an account', 'Save music and progress across devices. Guest files stay here unless you choose to copy them.', 'Create account'],
  reset: ['Reset password', 'Enter your email and we’ll send you a link to choose a new password.', 'Send reset link'],
  recovery: ['Choose a password', 'Use your new password the next time you sign in to Studio.', 'Save password'],
  library: ['Your library', 'Sign in on your other devices to see your music and practice history.'],
  copy: ['Copy guest library?', 'Check that you’re signed in to the right account before copying.'],
  backup: ['Review backup', 'Check the destination account. Your backup stays on this device until you confirm.'],
};

/** @typedef {{enabled:boolean, user?:{email:string}|null, provider?:string, guestCount?:number, busy?:boolean,
 *   recovery?:boolean, resetAvailable?:boolean, error?:string, notice?:string}} AccountState
 */

// Only the online edition mounts the dialog. Guests can play without opening it.
export function setupAccountUI(actions) {
  document.body.append($('accountTemplate').content.cloneNode(true));
  const dialog = $('accountDialog'), email = $('accountEmail'), password = $('accountPassword');
  const storageLabels = ['storageLabel', 'saveHelp', 'onlineNote'].map(id => $(id).textContent);
  /** @type {AccountState} */
  let state = { enabled: false };
  let screen = 'login';
  const backupFile = $('accountBackupFile');
  let selection = null;

  function showPassword(show) {
    password.type = show ? 'text' : 'password';
    $('showPassword').textContent = show ? 'Hide' : 'Show';
    $('showPassword').setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  }

  function navigate(next) {
    if (selection && next !== 'backup') {
      selection = null;
      backupFile.value = '';
      $('accountBackupName').textContent = $('backupCounts').textContent = '';
      actions.discardBackup();
    }
    screen = next;
    password.value = '';
    showPassword(false);
    $('accountStatus').textContent = $('accountError').textContent = '';
    dialog.scrollTop = 0;
  }

  function paint() {
    const member = Boolean(state.user);
    $('guestIcon').toggleAttribute('hidden', member);
    $('cloudIcon').toggleAttribute('hidden', !member);
    $('accountLabel').textContent = member ? 'Account' : 'Sign in';
    $('storageLabel').textContent = member ? 'Private account library' : 'Guest · Saved in this browser';
    $('saveHelp').textContent = member
      ? 'Sign in on another device to open your music and practice history. Reopen a lesson to see recent changes. Guest practice stays separate.'
      : 'Guests save music and progress in this browser. Clearing site data can erase them. Sign in to practice across devices. You can choose to copy your guest library later.';
    $('onlineNote').textContent = member ? 'Sign out on shared devices.' : 'Sign in to practice across devices.';

    const login = screen === 'login', join = screen === 'join', reset = screen === 'reset';
    const library = screen === 'library', copy = screen === 'copy', recovery = screen === 'recovery';
    const backup = screen === 'backup', reading = !!selection && !backup;
    const [title, intro, submit] = screens[screen];
    $('accountTitle').textContent = title;
    $('accountIntro').textContent = intro;
    $('accountForm').hidden = library || copy || backup;
    $('emailField').hidden = recovery;
    $('passwordField').hidden = reset;
    $('passwordLabel').textContent = recovery ? 'New password' : 'Password';
    $('passwordHint').hidden = !(join || recovery);
    password.autocomplete = login ? 'current-password' : 'new-password';
    password.minLength = login ? 1 : 8;
    $('accountSubmit').textContent = submit || '';
    $('forgotPassword').hidden = !login || state.resetAvailable === false;
    $('joinStudio').hidden = !login;
    $('accountBack').hidden = !(join || reset);
    $('stayGuest').hidden = !(login || join || reset);
    const provider = { google: 'Google', github: 'GitHub', apple: 'Apple' }[state.provider];
    $('accountOAuth').hidden = !provider || !(login || join);
    $('accountOAuth').textContent = provider ? 'Continue with ' + provider : '';

    $('accountIdentity').hidden = !(library || copy || backup);
    $('accountAddress').textContent = state.user?.email || '';
    $('accountHome').hidden = $('syncNow').hidden = !library;
    $('signOut').hidden = !(library || recovery);
    $('guestReview').hidden = $('cancelImport').hidden = !copy;
    $('backupSource').hidden = !actions.previewBackup;
    $('accountBackupReview').hidden = !backup;
    $('accountActions').hidden = backup;
    const count = state.guestCount;
    const pieces = count == null ? 'Saved pieces' : count === 1 ? '1 piece' : count + ' pieces';
    $('guestCount').textContent = count == null ? '' : pieces;
    $('guestCopyHint').textContent = count === 0
      ? 'You can copy guest progress even without a saved piece.'
      : 'Bring music and practice history from this browser into your account.';
    $('guestSummary').textContent = count === 0
      ? 'This copies your guest folders, finger choices and practice progress to your account.'
      : pieces + ', folders, finger choices and practice progress will be copied from this browser to your account.';

    for (const button of dialog.querySelectorAll('button:not(#accountClose)')) button.disabled = !!state.busy || reading;
    $('accountClose').disabled = backup && !!state.busy;
    email.disabled = !!state.busy || recovery;
    password.disabled = !!state.busy || reset;
    const progress = backup ? 'Importing your backup… Keep this window open.' : copy ? 'Copying your guest library…' : 'One moment…';
    $('accountStatus').textContent = reading ? 'Reading your backup on this device…' : state.notice || (state.busy ? progress : '');
    $('accountError').textContent = state.error || '';
  }

  function open() {
    if (state.enabled && !dialog.open) {
      dialog.showModal();
      dialog.scrollTop = 0;
    }
  }

  /** @param {AccountState} next */
  function render(next) {
    // Keep a snapshot so a controller updating the same state object in
    // place cannot carry a guest confirmation across account changes.
    const changed = !!state.user !== !!next.user || state.user?.email !== next.user?.email || !!state.recovery !== !!next.recovery;
    state = { ...next, user: next.user && { ...next.user } };
    $('account').hidden = !next.enabled;
    if (!next.enabled) {
      dialog.close();
      navigate('login');
      email.value = $('accountAddress').textContent = '';
      ['storageLabel', 'saveHelp', 'onlineNote'].forEach((id, index) => { $(id).textContent = storageLabels[index]; });
      return;
    }
    if (changed) {
      email.value = '';
      navigate(next.recovery ? 'recovery' : next.user ? 'library' : 'login');
    } else if (next.notice && !next.busy && !next.error) {
      if (screen === 'copy' || screen === 'backup') navigate('library');
      if (screen === 'join' || screen === 'reset') navigate('login');
    }
    paint();
    if (changed && dialog.open) $('accountTitle').focus();
    if (next.recovery && changed) open();
    if (dialog.open && (next.error || next.notice)) {
      $(next.error ? 'accountError' : 'accountStatus').scrollIntoView({ block: 'nearest' });
    }
  }

  function go(next) {
    state = { ...state, notice: '', error: '' };
    navigate(next);
    paint();
    if (dialog.open) $('accountTitle').focus();
  }
  $('account').onclick = open;
  function dismiss() {
    if ($('accountClose').disabled) return;
    dialog.close();
    email.value = '';
    if (state.enabled) go(state.recovery ? 'recovery' : state.user ? 'library' : 'login');
  }
  $('accountClose').onclick = $('stayGuest').onclick = dismiss;
  dialog.oncancel = event => { event.preventDefault(); dismiss(); };
  $('showPassword').onclick = () => showPassword(password.type === 'password');
  $('joinStudio').onclick = () => go('join');
  $('forgotPassword').onclick = () => go('reset');
  $('accountBack').onclick = () => go('login');
  $('importGuest').onclick = () => go('copy');
  $('cancelImport').onclick = () => go('library');
  $('confirmImport').onclick = () => actions.importGuest();
  $('importBackup').onclick = () => backupFile.click();
  backupFile.onchange = async () => {
    const file = backupFile.files[0];
    backupFile.value = '';
    if (!file || screen !== 'library' || !dialog.open || state.busy || selection) return;
    state = { ...state, notice: '', error: '' };
    selection = file;
    paint();
    try {
      const { pieces, rounds } = await actions.previewBackup(file);
      // A closed dialog or an account change invalidates an unfinished read.
      if (selection !== file) return;
      $('accountBackupName').textContent = file.name;
      $('backupCounts').textContent = (pieces === 1 ? '1 piece' : pieces + ' pieces') + ' · ' +
        (rounds === 1 ? '1 practice round' : rounds + ' practice rounds');
      go('backup');
    } catch (error) {
      if (selection !== file) return;
      navigate('library');
      state.error = error instanceof Error ? error.message : 'Couldn’t read this backup. Choose a Studio backup file and try again.';
      paint();
      $('accountError').scrollIntoView({ block: 'nearest' });
    }
  };
  $('cancelBackup').onclick = () => go('library');
  $('confirmBackup').onclick = () => {
    if (screen === 'backup' && selection && !state.busy) actions.importBackup();
  };
  $('syncNow').onclick = () => location.reload();
  $('signOut').onclick = () => actions.signOut();
  $('accountOAuth').onclick = () => actions.oauth(state.provider);
  $('accountForm').onsubmit = event => {
    event.preventDefault();
    if (state.busy || !state.enabled) return;
    const address = email.value.trim();
    if (screen === 'reset') actions.resetPassword(address);
    if (screen === 'recovery') actions.changePassword(password.value);
    if (screen === 'join') actions.signUp(address, password.value);
    if (screen === 'login') actions.signIn(address, password.value);
  };
  return { render, open };
}
