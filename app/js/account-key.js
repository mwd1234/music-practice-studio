// Keep the original guest and portable keys. A retry from an old tab must
// always write to the account that owned the tab, even after a sign-out.
/** @param {string} name @param {string|null} accountId */
export function accountKey(name, accountId) {
  return accountId ? 'studio.account.' + accountId + ':' + name : name;
}

export const fifthsKey = 'piano.fifths.v1';
