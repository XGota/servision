/**
 * Pairing codes (backend/README.md "Station pairing"): 8 characters from an alphabet without 0, O, 1, I and L.
 * The backend forgives case, spaces and dashes; the station tidies the same way before it sends anything.
 */

export const PAIRING_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const PAIRING_CODE_LENGTH = 8;
/** `name` is 1 to 60 characters. */
export const STATION_NAME_MAX = 60;

/** Upper-cases and keeps only characters the alphabet has, at most `PAIRING_CODE_LENGTH` of them. */
export function typedPairingCode(raw: string): string {
  let out = "";
  for (const ch of raw.toUpperCase()) {
    if (PAIRING_CODE_ALPHABET.includes(ch)) out += ch;
    if (out.length === PAIRING_CODE_LENGTH) break;
  }
  return out;
}

/**
 * The code to send, or null if `raw` cannot be one. Unlike `typedPairingCode` this does not drop characters
 * the alphabet lacks: a code with an "O" in it is a typo, not a code with the "O" removed.
 */
export function cleanPairingCode(raw: string): string | null {
  const code = raw.replace(/[\s-]+/g, "").toUpperCase();
  if (code.length !== PAIRING_CODE_LENGTH) return null;
  for (const ch of code) if (!PAIRING_CODE_ALPHABET.includes(ch)) return null;
  return code;
}

/** The trimmed station name, or null if it is empty or too long. */
export function cleanStationName(raw: string): string | null {
  const name = raw.trim();
  return name.length >= 1 && name.length <= STATION_NAME_MAX ? name : null;
}
