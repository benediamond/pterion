// Where the leaderboards and GitHub auth service live, without a trailing slash.
//
// For same-origin HttpOnly session cookies (__Host-pterion_session), deploy the API behind the
// same HTTPS origin as the static site (e.g. CloudFront or Worker route forwarding /auth/* and
// /api/*) and set AUTH = '' and SCORES = '/api'. While SCORES is empty, runs stay in this browser.
export const SCORES = 'https://pterion-scores.pterion.workers.dev';
export const AUTH = '';
