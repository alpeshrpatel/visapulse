// Firebase Authentication for Google and Facebook. The Firebase web config is public by design; it
// identifies the project and is not a secret. It is read at build time, so set the VITE_FIREBASE_*
// variables wherever the site is built (locally in .env.local, on Cloudflare as build variables).
//
// The SDK loads only when someone clicks Sign in, so the main page bundle does not grow.

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
}

export const firebaseConfigured = Boolean(config.apiKey && config.authDomain && config.projectId && config.appId)

let authPromise = null

function getFirebaseAuth() {
  if (!authPromise) {
    authPromise = Promise.all([import('firebase/app'), import('firebase/auth')]).then(([app, auth]) => {
      const firebaseApp = app.getApps().length ? app.getApps()[0] : app.initializeApp(config)
      return auth.getAuth(firebaseApp)
    })
  }
  return authPromise
}

// Opens the provider's sign-in popup and resolves with a Firebase ID token for the Worker to verify.
// Rejects with an error whose `code` is a Firebase code, such as 'auth/popup-closed-by-user'.
export async function signInWithProvider(name) {
  const auth = await getFirebaseAuth()
  const { GoogleAuthProvider, FacebookAuthProvider, signInWithPopup } = await import('firebase/auth')
  const provider = name === 'facebook' ? new FacebookAuthProvider() : new GoogleAuthProvider()
  const result = await signInWithPopup(auth, provider)
  return result.user.getIdToken()
}

export async function signOutOfFirebase() {
  if (!authPromise) return
  const { signOut } = await import('firebase/auth')
  await signOut(await getFirebaseAuth())
}
