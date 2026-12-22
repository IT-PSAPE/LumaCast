// Fixed copy for Settings and the loopback result page. Never interpolate
// Google's response, an IPC error or a callback URL into the page.
const clientErrors = {
  'missing client secret': 'This app is missing a Google sign-in credential. Update the app or contact support.',
  invalid_client: 'Google rejected the app’s credentials. Update the app or contact support.',
  unauthorized_client: 'Google hasn’t authorized this app for YouTube sign-in. Contact support.',
  redirect_uri_mismatch: 'Google rejected the app’s return address. Update the app or contact support.',
};

export function youtubeClientErrorMessage(message: string): string | undefined {
  const reason = /^Google token (?:exchange|refresh) failed \(\d+, ([a-z_ ]+)\)\.$/.exec(message)?.[1];
  return Object.entries(clientErrors).find(([key, text]) => key === reason || text === message)?.[1];
}
