export type MessageEntity =
  | { kind: "text"; value: string }
  | { kind: "url"; value: string; href: string }
  | { kind: "handle"; value: string; username: string }
  | { kind: "email"; value: string; href: string }
  | { kind: "phone"; value: string; href: string; copyValue: string };

const ENTITY_REGEX =
  /(https?:\/\/[^\s<>"']+)|(SPV@[^\s.,!?;:()[\]{}<>]+)|([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})|(\+?\d[\d\s().-]{6,}\d)/gi;

const TRAILING_URL_PUNCTUATION = /[.,!?;:)\]}]+$/;

export function normalizePhoneForDial(raw: string): string {
  const trimmed = raw.trim();
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  return hasPlus ? `+${digits}` : digits;
}

export function isValidPhoneCandidate(raw: string, beforeChar: string, afterChar: string): boolean {
  if (beforeChar && /[A-Za-z0-9_]/.test(beforeChar)) return false;
  if (afterChar && /[A-Za-z0-9_]/.test(afterChar)) return false;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return false;
  // Avoid matching ISO dates like 2026-12-11
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return false;
  return true;
}

export function parseMessageEntities(content: string): MessageEntity[] {
  if (!content) return [];
  const result: MessageEntity[] = [];
  let lastIndex = 0;
  ENTITY_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = ENTITY_REGEX.exec(content)) !== null) {
    const [full, url, handle, email, phone] = match;
    if (match.index > lastIndex) {
      result.push({ kind: "text", value: content.slice(lastIndex, match.index) });
    }
    if (url) {
      const cleaned = url.replace(TRAILING_URL_PUNCTUATION, "");
      const trailing = url.slice(cleaned.length);
      result.push({ kind: "url", value: cleaned, href: cleaned });
      if (trailing) result.push({ kind: "text", value: trailing });
    } else if (handle) {
      result.push({ kind: "handle", value: handle, username: handle.slice(4) });
    } else if (email) {
      result.push({ kind: "email", value: email, href: `mailto:${email.trim()}` });
    } else if (phone) {
      const beforeChar = match.index > 0 ? content[match.index - 1] : "";
      const afterChar = match.index + full.length < content.length ? content[match.index + full.length] : "";
      if (isValidPhoneCandidate(phone, beforeChar, afterChar)) {
        const dial = normalizePhoneForDial(phone);
        result.push({ kind: "phone", value: phone, href: `tel:${dial}`, copyValue: phone.trim() });
      } else {
        result.push({ kind: "text", value: phone });
      }
    }
    lastIndex = match.index + full.length;
  }

  if (lastIndex < content.length) {
    result.push({ kind: "text", value: content.slice(lastIndex) });
  }
  return result;
}
