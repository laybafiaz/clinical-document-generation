import type { Metadata } from "next";
import Link from "next/link";
import { SiteFooter } from "@/components/SiteFooter";
import styles from "../login/login.module.css";

export const metadata: Metadata = {
  title: "Signed out",
};

// Public landing page after sign-out. PingOne's signoff redirects here
// (registered as the app's Signoff URL), and the backend falls back to it
// when there is no IdP session to end. It must stay outside the auth gate,
// otherwise logging out would bounce the user straight back into PingOne.
export default function SignedOutPage() {
  return (
    <div className={styles.page}>
      <div className={styles.gate}>
        <div className={styles.sheet}>
          <span className={styles.logo}>DocGen</span>
          <h1 className={styles.heading}>You are signed out</h1>
          <p className={styles.muted}>
            Your DocGen session has ended. Close this tab, or log in again to
            continue.
          </p>
          <Link href="/login" className={styles.primary} style={{ marginTop: 28 }}>
            Log In Again
          </Link>
          <p className={styles.legal}>Shared computer? Close the browser when you are done.</p>
        </div>
      </div>
      <SiteFooter />
    </div>
  );
}
