/*
  OPTIONAL: Firebase configuration for Google Sign-In + cloud history.
  1. Create a Firebase project.
  2. Add a Web App and copy its config values below.
  3. Enable Authentication > Sign-in method > Google.
  4. Create a Firestore database and deploy firestore.rules.
  5. Add your website domain under Authentication > Settings > Authorized domains.

  Do not paste a service-account/private key here. Firebase web config is public;
  Firestore Security Rules are what protect each user's history.
*/
window.FLASHLINK_FIREBASE_CONFIG = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  appId: ""
};
