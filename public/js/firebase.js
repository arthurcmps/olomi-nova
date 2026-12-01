// Importações oficiais do Firebase (Versão 10.12.3)
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.3/firebase-app.js";
import { initializeFirestore } from "https://www.gstatic.com/firebasejs/10.12.3/firebase-firestore.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.3/firebase-auth.js";
import { getStorage } from "https://www.gstatic.com/firebasejs/10.12.3/firebase-storage.js";
import { getMessaging } from "https://www.gstatic.com/firebasejs/10.12.3/firebase-messaging.js";

// ==========================================
// 1. CREDENCIAIS DO PROJETO
// ==========================================
const firebaseConfig = {
  apiKey: "AIzaSyBF12hSZxCHFCp8PYq_p8kEvtZS_JbhC0k",
  authDomain: "olomi-428be.firebaseapp.com",
  projectId: "olomi-428be",
  storageBucket: "olomi-428be.firebasestorage.app",
  messagingSenderId: "914110620241",
  appId: "1:914110620241:web:9fcedc4651822e8a94ce70",
  measurementId: "G-TB11JRLDNK"
};

// ==========================================
// 2. INICIALIZAÇÃO DO APLICATIVO
// ==========================================
const app = initializeApp(firebaseConfig);

// ==========================================
// 3. FIRESTORE
// ==========================================
// Forçamos Long Polling para manter a compatibilidade
// com ambientes como Safari/iPhone.
const db = initializeFirestore(app, {
  experimentalForceLongPolling: true
});

// ==========================================
// 4. AUTENTICAÇÃO
// ==========================================
const auth = getAuth(app);

// ==========================================
// 5. STORAGE
// ==========================================
const storage = getStorage(app);

// ==========================================
// 6. FIREBASE CLOUD MESSAGING
// ==========================================
const messaging = getMessaging(app);

// ==========================================
// EXPORTAÇÕES
// ==========================================
export {
  app,
  db,
  auth,
  storage,
  messaging
};