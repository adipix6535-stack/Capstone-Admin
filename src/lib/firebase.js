// Firebase initialization for Next.js App Router

import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyA3VHoPVO8MSGKPjuXh_oqIpO__PZewshw",
  authDomain: "capstone-project-db19c.firebaseapp.com",
  projectId: "capstone-project-db19c",
  storageBucket: "capstone-project-db19c.firebasestorage.app",
  messagingSenderId: "393231518906",
  appId: "1:393231518906:web:47cc99b1a84ced3b824683",
  measurementId: "G-4ZKM0EYHE6"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);

// Export Firestore DB
export const db = getFirestore(app);


