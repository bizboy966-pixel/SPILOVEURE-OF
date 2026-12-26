/** Pure helpers for job offers: how to reach the recruiter and show the pay. */

export type JobAction = { key: "whatsapp" | "call" | "email" | "link"; label: string; url: string };

// Countries whose local numbers start with a 0 that disappears abroad.
const DROPS_LEADING_ZERO = new Set(["GH", "NG", "KE", "UG", "RW", "TZ", "ZA", "EG", "CD"]);

export function internationalDigits(contact: string, dial: string, country: string): string {
  const raw = contact.trim();
  let digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) return digits;
  if (digits.startsWith("00")) return digits.slice(2);
  const code = dial.replace(/\D/g, "");
  if (!code || (digits.startsWith(code) && digits.length >= code.length + 8)) return digits;
  if (DROPS_LEADING_ZERO.has(country)) digits = digits.replace(/^0/, "");
  return code + digits;
}

export function phoneInContact(contact: string): string {
  const match = contact.match(/\+?\d[\d\s().-]{4,}\d/);
  return match && match[0].replace(/\D/g, "").length >= 6 ? match[0] : "";
}

/**
 * `onWhatsApp` is chosen at publication. Older offers have no answer, so both
 * WhatsApp and a call are offered rather than guessing.
 */
export function jobContactActions(
  contact: string, onWhatsApp: boolean | null | undefined, dial: string, country: string,
): JobAction[] {
  const value = (contact || "").trim();
  if (!value) return [];
  if (/^[\w.+-]+@[\w-]+\.[\w.-]+$/.test(value)) {
    return [{ key: "email", label: "Écrire au recruteur", url: `mailto:${value}` }];
  }
  if (/^(https?:\/\/)?(wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com)\//i.test(value)) {
    const url = /^https?:/i.test(value) ? value : `https://${value}`;
    return [{ key: "whatsapp", label: "Discuter sur WhatsApp", url }];
  }
  if (/^https?:\/\//i.test(value)) return [{ key: "link", label: "Ouvrir le lien", url: value }];
  const phone = phoneInContact(value);
  if (!phone) return [];
  const whatsapp: JobAction = {
    key: "whatsapp", label: "Discuter sur WhatsApp",
    url: `https://wa.me/${internationalDigits(phone, dial, country)}`,
  };
  const call: JobAction = { key: "call", label: "Appeler le recruteur", url: `tel:${phone.replace(/[^\d+]/g, "")}` };
  if (onWhatsApp === true) return [whatsapp];
  if (onWhatsApp === false) return [call];
  return [whatsapp, call];
}

/** A bare amount gets digit grouping and the local currency; free text is kept. */
export function formatSalary(salary: string, country: string): string {
  const value = salary.trim();
  if (!/^\d[\d\s.]*$/.test(value)) return value;
  const amount = value.replace(/\D/g, "").replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const fcfa = ["BJ", "BF", "CI", "GW", "ML", "NE", "SN", "TG", "CM", "CG", "GA", "CF", "TD"];
  return fcfa.includes(country) ? `${amount} FCFA` : amount;
}
