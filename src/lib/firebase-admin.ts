import firebaseConfig from '../../firebase-applet-config.json';

/**
 * Initialize Firebase Admin only when a request actually needs Firebase token
 * verification. Keeping the SDK out of the Worker module-evaluation phase
 * avoids global-scope runtime work during Cloudflare Worker startup.
 */
export async function verifyFirebaseIdToken(idToken: string) {
  const [{ getApp, getApps, initializeApp }, { getAuth }] = await Promise.all([
    import('firebase-admin/app'),
    import('firebase-admin/auth'),
  ]);

  const adminApp = getApps().length
    ? getApp()
    : initializeApp({ projectId: firebaseConfig.projectId });

  return getAuth(adminApp).verifyIdToken(idToken);
}
