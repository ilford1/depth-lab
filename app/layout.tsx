import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import "./globals.css";
import "./v2.css";
import "./video.css";
const sans = Geist({ variable: "--font-sans", subsets: ["latin"] });
const mono = Geist_Mono({ variable: "--font-mono", subsets: ["latin"] });
export const metadata: Metadata = { title: "DepthLab — Depth-aware photo & video editor", description: "A local editor for depth-map-based photo and video adjustments." };
export default function RootLayout({children}:{children:React.ReactNode}) { return <html lang="en"><body className={`${sans.variable} ${mono.variable}`}><nav className="mode-nav"><Link href="/">Photo</Link><Link href="/motion">Depth Motion</Link><Link href="/parallax">Parallax</Link></nav>{children}</body></html>; }
