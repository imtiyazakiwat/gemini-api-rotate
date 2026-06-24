import { cert, getApp, getApps, initializeApp, type App } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

/**
 * Initialise (once) the Firebase Admin SDK using service-account credentials
 * from environment variables. Safe across hot reloads and serverless reuse.
 */
function init(): App {
  if (getApps().length) return getApp();

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  // Private key may arrive with literal "\n" sequences (Vercel env vars).
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");

  if (!projectId || !clientEmail || !privateKey) {
    throw new Error(
      "Missing Firebase Admin credentials: set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY."
    );
  }

  return initializeApp({
    credential: cert({ projectId, clientEmail, privateKey }),
  });
}

export const adminApp = init();
export const adminAuth = getAuth(adminApp);
export const adminDb = getFirestore(adminApp);

// Ensure undefined fields don't crash writes.
try {
  adminDb.settings({ ignoreUndefinedProperties: true });
} catch {
  // settings() throws if called after first use; ignore on warm reuse.
}
