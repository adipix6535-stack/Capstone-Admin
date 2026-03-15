// app/firebaseConfig.ts
import { initializeApp } from "firebase/app";

const firebaseConfig = {
  apiKey: "AIzaSyA3VHoPVO8MSGKPjuXh_oqIpO__PZewshw",
  authDomain: "capstone-project-db19c.firebaseapp.com",
  projectId: "capstone-project-db19c",
  storageBucket: "capstone-project-db19c.firebasestorage.app",
  messagingSenderId: "393231518906",
  appId: "1:393231518906:web:47cc99b1a84ced3b824683",
  measurementId: "G-4ZKM0EYHE6"
};

export const app = initializeApp(firebaseConfig);
