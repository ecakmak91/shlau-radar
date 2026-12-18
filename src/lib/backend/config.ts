import "server-only"

/**
 * The Amplify Gen 3 backend this server talks to.
 *
 * `aws amplifygen3 local run` sets both variables for the dev server it starts,
 * and every deployment of an app with a backend sets them at build and runtime.
 * The publishable key is a client key (anon role); nothing here bypasses RLS.
 */
export function backendConfig() {
  const url = process.env.AMPLIFY_BACKEND_URL
  const publishableKey = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY
  if (!url || !publishableKey) {
    throw new Error(
      "AMPLIFY_BACKEND_URL and AMPLIFY_BACKEND_PUBLISHABLE_KEY are not set. " +
        "Start the app with `aws amplifygen3 local run`.",
    )
  }
  return { url: url.replace(/\/+$/, ""), publishableKey, authUrl: `${url.replace(/\/+$/, "")}/auth` }
}
