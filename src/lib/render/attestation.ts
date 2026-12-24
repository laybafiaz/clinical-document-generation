import { readFileSync } from "node:fs";
import path from "node:path";
import { parseAttestationImage, type Attestation } from "./attestationFooter";

// Server-side source of the export attestation (PM item 11). Both parts are
// configuration supplied by the owner, so nothing shows until they arrive:
//   DOCGEN_WEB_ATTESTATION_TEXT  the fixed attestation sentence;
//   public/branding/footer.png   the system footer image (PNG or JPG bytes).
// The text is fixed configuration and never model output. This reads the disk,
// so it stays out of the browser bundle; the render helpers in
// attestationFooter.ts are the shared part.

export const ATTESTATION_IMAGE_PATH = path.join("public", "branding", "footer.png");

let cached: { value: Attestation | null } | undefined;

export function loadAttestation(
  env: Record<string, string | undefined> = process.env,
  root: string = process.cwd(),
): Attestation | null {
  const text = (env.DOCGEN_WEB_ATTESTATION_TEXT ?? "").trim();
  if (!text) return null;
  let bytes: Uint8Array | null = null;
  try {
    bytes = new Uint8Array(readFileSync(path.join(root, ATTESTATION_IMAGE_PATH)));
  } catch {
    // No image file: the text alone is the attestation.
  }
  if (!bytes) return { text };
  // docx cannot embed SVG; only real PNG or JPG bytes are accepted.
  const image = parseAttestationImage(bytes);
  if (!image) {
    console.warn(`${ATTESTATION_IMAGE_PATH} is not a complete PNG or JPG image (Word cannot embed SVG); the footer image is skipped.`);
    return { text };
  }
  return { text, image };
}

// Read once and cached for the life of the process.
export function attestation(): Attestation | null {
  cached ??= { value: loadAttestation() };
  return cached.value;
}

export function resetAttestationCache(): void {
  cached = undefined;
}
