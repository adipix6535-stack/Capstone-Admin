import "./globals.css";
import { CartProvider } from "./context/CartContext";
import Navbar from "../components/Navbar";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { ReactNode } from "react";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
  <Navbar />
        <div className="pt-20"> {/* padding so navbar doesn't overlap */}
          {children}
        </div>
      </body>
    </html>

  );
}
