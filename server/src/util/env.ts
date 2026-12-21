/**
 * This process's environment without what lets its holder reach the systems the server uses: the database and search
 * index addresses (which carry their passwords), the model, layout and sign-in services' keys, the platform's token,
 * the first administrator's password. A process that reads untrusted bytes (a file's reading, an HWP file's pages, a
 * converter) is given this, so that a file which breaks its reader finds nothing there to take. What the reading needs
 * (its limits, the converter's path, the locale, PATH and HOME for the converter) stays.
 */
const SECRET = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|_URL)$/i;

export function withoutSecrets(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !SECRET.test(name)));
}
