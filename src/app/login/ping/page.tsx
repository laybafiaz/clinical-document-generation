"use client";

import { Suspense, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/contexts/AuthContext";
import { pathForDefaultPage } from "@/lib/rbac";
import styles from "./ping.module.css";

// Stand-in for the Ping sign-on screen. Each row maps to a seeded backend account.
const SSO_IDENTITIES = [
  {
    key: "skill-creator",
    role: "Skill Creator",
    name: "Maya Patel",
    email: "maya.patel@example.com",
    blurb: "Authors skills and submits them for publishing",
    email_backed: true,
  },
  {
    key: "document-creator",
    role: "Doc Author",
    name: "Sarah Chen",
    email: "sarah.chen@example.com",
    blurb: "Generates and reviews documents in DocGen",
    email_backed: true,
  },
  {
    key: "system-admin",
    role: "System Admin",
    name: "Alex Rivera",
    email: "alex.rivera@example.com",
    blurb: "Accounts, skill usage, and the audit trail",
    email_backed: true,
  },
  {
    key: "business-admin",
    role: "Business Admin",
    name: "Jordan Lee",
    email: "jordan.lee@example.com",
    blurb: "Reviews the publish queue and approves skills",
    email_backed: true,
  },
] as const;

const DEV_PASSWORD = "demo";

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function BrandMark() {
  return <span className={styles.logo}>DocGen</span>;
}

function noSubscription(): () => void {
  return () => {};
}

function PingScreen() {
  const { signIn } = useAuth();
  const router = useRouter();
  // True only after hydration, so the server and first client render match.
  const ready = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false
  );
  const [selected, setSelected] = useState<string>(SSO_IDENTITIES[0].key);
  const [inactive, setInactive] = useState(false);
  const [stage, setStage] = useState<"idle" | "signing">("idle");
  const [error, setError] = useState<string | null>(null);

  async function handleSignIn() {
    const identity = SSO_IDENTITIES.find((i) => i.key === selected);
    if (!identity) return;

    setError(null);
    setStage("signing");
    await delay(700);

    // Ping can authenticate someone whose DocForge account is deactivated. The
    // rejection has to happen after the IdP, on the way back in.
    if (inactive) {
      router.replace("/login?error=account_inactive");
      return;
    }

    if (!identity.email_backed) {
      router.replace("/login/preview/business-admin");
      return;
    }

    try {
      const session = await signIn(identity.email, DEV_PASSWORD);
      router.replace(pathForDefaultPage(session.defaultPage));
    } catch {
      setStage("idle");
      setError("Could not complete sign-in.");
    }
  }

  if (!ready) {
    return (
      <div className={styles.page}>
        <div className={styles.card}>
          <BrandMark />
          <p className={styles.sub}>Loading…</p>
        </div>
      </div>
    );
  }

  if (stage === "signing") {
    const identity = SSO_IDENTITIES.find((i) => i.key === selected);
    return (
      <div className={styles.page}>
        <div className={styles.card}>
          <BrandMark />
          <div className={styles.working}>
            <span className={styles.spinner} aria-hidden="true" />
            <p className={styles.workingText} role="status">
              Signing in as {identity?.name}…
            </p>
            <p className={styles.workingSub}>Returning you to DocGen</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <p className={styles.sim}>
        Simulated sign-on page until the identity provider is connected
      </p>

      <div className={styles.card}>
        <BrandMark />
        <h1 className={styles.heading}>Log in</h1>
        <p className={styles.sub}>to continue to DocGen</p>

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}

        <fieldset className={styles.group}>
          <legend className={styles.legend}>Choose an account</legend>
          {SSO_IDENTITIES.map((identity) => {
            const active = selected === identity.key;
            return (
              <label
                key={identity.key}
                className={active ? styles.optionActive : styles.option}
              >
                <input
                  type="radio"
                  name="identity"
                  value={identity.key}
                  checked={active}
                  onChange={() => setSelected(identity.key)}
                  className={styles.radio}
                />
                <span className={styles.avatar} aria-hidden="true">
                  {identity.name
                    .split(" ")
                    .map((part) => part[0])
                    .join("")}
                </span>
                <span className={styles.optionText}>
                  <span className={styles.optionTop}>
                    <strong>{identity.name}</strong>
                    <span className={styles.role}>{identity.role}</span>
                  </span>
                  <span className={styles.optionMeta}>{identity.email}</span>
                  <span className={styles.optionBlurb}>{identity.blurb}</span>
                </span>
              </label>
            );
          })}
        </fieldset>

        <label className={styles.edge}>
          <input
            type="checkbox"
            checked={inactive}
            onChange={(e) => setInactive(e.target.checked)}
          />
          Treat this account as deactivated
        </label>

        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primary}
            onClick={handleSignIn}
          >
            Log In
          </button>
          <button
            type="button"
            className={styles.secondary}
            onClick={() => router.replace("/login")}
          >
            Cancel
          </button>
        </div>
      </div>

      <p className={styles.foot}>
        Real flow: <code>GET /api/auth/login</code> → Ping →{" "}
        <code>GET /api/auth/callback</code> → persona landing page
      </p>
    </div>
  );
}

export default function PingPage() {
  return (
    <Suspense
      fallback={
        <div className={styles.page}>
          <div className={styles.card}>
            <BrandMark />
            <p className={styles.sub}>Loading…</p>
          </div>
        </div>
      }
    >
      <PingScreen />
    </Suspense>
  );
}
