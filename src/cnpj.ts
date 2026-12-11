/**
 * Deterministic validation for numeric and alphanumeric Brazilian CNPJs (IN RFB 2.229/2024).
 * 1:1 TypeScript port of brazil-kyb-pack/src/cnpj.py.
 */

const WEIGHTS_DV1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;
const WEIGHTS_DV2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;
const BASE_PATTERN = /^[0-9A-Z]{12}[0-9]{2}$/;
const BASE12_PATTERN = /^[0-9A-Z]{12}$/;

/** Strip formatting characters and normalize alphanumeric CNPJs to uppercase. */
export function cleanCnpj(raw: string | null | undefined): string {
  if (!raw) return "";
  return String(raw)
    .replace(/[^0-9A-Za-z]/g, "")
    .toUpperCase();
}

/** Return true if the cleaned 14-char CNPJ uses letters in its 12-char base. */
export function isAlphanumericCnpj(cnpj: string): boolean {
  if (cnpj.length !== 14) return false;
  for (let i = 0; i < 12; i++) {
    const code = cnpj.charCodeAt(i);
    if (code >= 65 && code <= 90) return true; // 'A'..'Z'
  }
  return false;
}

/** Convert ASCII character to Modulo 11 numeric weight value (ord(ch) - 48). */
function charValue(ch: string): number {
  return ch.charCodeAt(0) - 48;
}

function calcDv(prefix: string, weights: readonly number[]): string {
  let total = 0;
  for (let i = 0; i < weights.length; i++) {
    total += charValue(prefix[i]) * weights[i];
  }
  const remainder = total % 11;
  return remainder < 2 ? "0" : String(11 - remainder);
}

/** Compute the two Modulo 11 check digits for a 12-character numeric or alphanumeric base. */
export function computeCnpjCheckDigits(base12: string): string {
  const normalized = cleanCnpj(base12);
  if (normalized.length !== 12 || !BASE12_PATTERN.test(normalized)) {
    throw new Error("CNPJ base must be exactly 12 alphanumeric characters [0-9A-Z].");
  }
  const dv1 = calcDv(normalized, WEIGHTS_DV1);
  const dv2 = calcDv(normalized + dv1, WEIGHTS_DV2);
  return dv1 + dv2;
}

/** Validate numeric and alphanumeric CNPJ format and Modulo 11 check digits. */
export function isValidCnpj(cnpj: string): boolean {
  if (!cnpj || !BASE_PATTERN.test(cnpj)) {
    return false;
  }
  if (cnpj === cnpj[0].repeat(14)) {
    return false;
  }
  const expectedDvs = computeCnpjCheckDigits(cnpj.slice(0, 12));
  return cnpj.slice(-2) === expectedDvs;
}

/** Format a cleaned 14-character CNPJ as XX.XXX.XXX/XXXX-XX. */
export function formatCnpj(cnpj: string): string {
  const cleaned = cleanCnpj(cnpj);
  if (cleaned.length !== 14) return cleaned;
  return `${cleaned.slice(0, 2)}.${cleaned.slice(2, 5)}.${cleaned.slice(5, 8)}/${cleaned.slice(8, 12)}-${cleaned.slice(12, 14)}`;
}
