// VexoCrm/src/lib/firebase.ts
import { GoogleLoginError, decideGoogleLogin } from "@/lib/googleLogin";
import { FirebaseApp, getApp, getApps, initializeApp } from "firebase/app";
import {
  Auth,
  AuthCredential,
  EmailAuthProvider,
  GoogleAuthProvider,
  getAdditionalUserInfo,
  linkWithCredential,
  signInWithPopup,
  IdTokenResult,
  User,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  updateProfile,
} from "firebase/auth";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
};

if (!firebaseConfig.apiKey || !firebaseConfig.projectId) {
  throw new Error(
    "Missing Firebase env vars. Set VITE_FIREBASE_API_KEY and VITE_FIREBASE_PROJECT_ID in .env"
  );
}

const app: FirebaseApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth: Auth = getAuth(app);
if (typeof window !== "undefined") {
  (window as any).__FIREBASE_AUTH__ = auth;
}

export async function loginWithEmail(email: string, password: string): Promise<User> {
  const userCredential = await signInWithEmailAndPassword(auth, email, password);
  return userCredential.user;
}

export async function registerWithEmail(
  email: string,
  password: string,
  displayName?: string
): Promise<User> {
  const userCredential = await createUserWithEmailAndPassword(auth, email, password);

  if (displayName) {
    await updateProfile(userCredential.user, { displayName });
  }

  return userCredential.user;
}

export async function logout(): Promise<void> {
  await signOut(auth);
}

export async function getIdToken(forceRefresh = false): Promise<string | null> {
  if (!auth.currentUser) return null;
  return auth.currentUser.getIdToken(forceRefresh);
}

export async function getCurrentIdTokenResult(forceRefresh = false): Promise<IdTokenResult | null> {
  if (!auth.currentUser) return null;
  return auth.currentUser.getIdTokenResult(forceRefresh);
}

export function getCurrentUser(): User | null {
  return auth.currentUser;
}

// Entrar com Google (03/12/2026). Enquanto a conferência "é usuário do Vexo?" roda, o app não vê o login: senão ele
// navegaria para dentro antes de a conta desconhecida ser apagada.
let googleCheckPending = false;
const authListeners = new Set<(user: User | null) => void>();
let authUnsubscribe: (() => void) | null = null;

function emitAuth(user: User | null) {
  for (const cb of authListeners) cb(user);
}

export function onAuthChange(callback: (user: User | null) => void): () => void {
  authListeners.add(callback);
  if (!authUnsubscribe) {
    authUnsubscribe = onAuthStateChanged(auth, (user) => {
      if (googleCheckPending) return;
      emitAuth(user);
    });
  }
  return () => {
    authListeners.delete(callback);
    if (authListeners.size === 0 && authUnsubscribe) {
      authUnsubscribe();
      authUnsubscribe = null;
    }
  };
}

/** Conta do Google que ainda precisa ser ligada a uma conta de senha (mesmo e-mail). */
let pendingGoogleLink: { email: string; credential: AuthCredential } | null = null;

export function getPendingGoogleLinkEmail(): string | null {
  return pendingGoogleLink?.email ?? null;
}

/** Depois do login com senha: liga o Google guardado, se o e-mail bater. Falha aqui não derruba o login. */
export async function linkPendingGoogleCredential(): Promise<boolean> {
  const user = auth.currentUser;
  if (!pendingGoogleLink || !user?.email) return false;
  if (user.email.toLowerCase() !== pendingGoogleLink.email.toLowerCase()) return false;
  try {
    await linkWithCredential(user, pendingGoogleLink.credential);
    pendingGoogleLink = null;
    return true;
  } catch {
    return false;
  }
}

/**
 * Entrar com Google. Só entra quem já é usuário do Vexo: conta nova criada pelo Google é apagada na hora e o login é
 * recusado. Permissões continuam as do usuário (claims do Firebase). E-mail que já entra com senha (fora do Gmail)
 * vira "ligar contas": o erro traz o e-mail e o Login pede a senha uma vez.
 */
export async function loginWithGoogle(): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  googleCheckPending = true;
  try {
    let cred;
    try {
      cred = await signInWithPopup(auth, provider);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === "auth/account-exists-with-different-credential") {
        const credential = GoogleAuthProvider.credentialFromError(err as never);
        const email = (err as { customData?: { email?: string } })?.customData?.email || "";
        if (credential && email) pendingGoogleLink = { email, credential };
        throw new GoogleLoginError("needs_link", email);
      }
      throw err;
    }
    const decision = decideGoogleLogin({
      isNewUser: getAdditionalUserInfo(cred)?.isNewUser === true,
      claims: (await cred.user.getIdTokenResult(true)).claims,
    });
    if (decision === "delete_and_refuse") {
      await cred.user.delete().catch(() => signOut(auth));
      throw new GoogleLoginError("not_registered", cred.user.email || "");
    }
    if (decision === "refuse") {
      await signOut(auth);
      throw new GoogleLoginError("not_registered", cred.user.email || "");
    }
    return cred.user;
  } finally {
    googleCheckPending = false;
    emitAuth(auth.currentUser);
  }
}

export async function resetPassword(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email);
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const user = auth.currentUser;

  if (!user?.email) {
    throw new Error("Usuário não autenticado");
  }

  const credential = EmailAuthProvider.credential(user.email, currentPassword);
  await reauthenticateWithCredential(user, credential);
  await updatePassword(user, newPassword);
}

export async function updateUserProfile(displayName: string): Promise<void> {
  const user = auth.currentUser;

  if (!user) {
    throw new Error("Usuário não autenticado");
  }

  await updateProfile(user, { displayName });
}

export { app, auth };
export type { User };
