// Shared by the app and the server, so both agree on what counts as the same person.
export function normalizeIdentifier(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim().toLowerCase();
  if (s.includes('@')) return s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@.]+$/.test(s) ? s : null;
  const digits = s.replace(/[\s().-]/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  if (/^0[6-9]\d{9}$/.test(digits)) return `+91${digits.slice(1)}`;
  if (/^91[6-9]\d{9}$/.test(digits)) return `+${digits}`;
  if (/^\+[1-9]\d{7,14}$/.test(digits)) return digits;
  return null;
}

// A UPI ID such as name@okaxis or 9876543210@ybl.
export function normalizeUpi(input) {
  const s = typeof input === 'string' ? input.trim().toLowerCase() : '';
  return /^[a-z0-9][a-z0-9._-]{1,99}@[a-z][a-z0-9]{1,49}$/.test(s) ? s : null;
}

// Stretches the password on the device. The password itself is never sent anywhere.
export async function deriveKey(identifier, password) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000, salt: enc.encode(`hisaab:${identifier}`) }, base, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
