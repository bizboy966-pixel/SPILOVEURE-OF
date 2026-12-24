export type HttpTextPart = {
  text: string;
  href?: string;
};

const HTTP_URL_REGEX = /https?:\/\/[^\s<>"']+/gi;
const TRAILING_SENTENCE_PUNCTUATION = /[.,!?;:]$/;

function trimSentencePunctuation(value: string): string {
  let end = value.length;
  while (end > 0 && TRAILING_SENTENCE_PUNCTUATION.test(value[end - 1])) {
    end -= 1;
  }

  for (const [opening, closing] of [["(", ")"], ["[", "]"], ["{", "}"]]) {
    while (end > 0 && value[end - 1] === closing) {
      const candidate = value.slice(0, end);
      const openCount = candidate.split(opening).length - 1;
      const closeCount = candidate.split(closing).length - 1;
      if (closeCount <= openCount) break;
      end -= 1;
    }
  }

  return value.slice(0, end);
}

/**
 * Splits text into safe HTTP(S) links and plain text without changing any
 * surrounding characters, including punctuation and line breaks.
 */
export function splitHttpLinks(source: string): HttpTextPart[] {
  const parts: HttpTextPart[] = [];
  const pushPlainText = (text: string) => {
    const previous = parts[parts.length - 1];
    if (previous && !previous.href) {
      previous.text += text;
    } else {
      parts.push({ text });
    }
  };
  HTTP_URL_REGEX.lastIndex = 0;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = HTTP_URL_REGEX.exec(source)) !== null) {
    const raw = match[0];
    const rawUrl = trimSentencePunctuation(raw);
    let href: string | undefined;

    try {
      // Reject URL parser coercions that could turn malformed input into a
      // different destination, and allow only explicit HTTP(S) destinations.
      if (
        rawUrl &&
        !/[\\\u0000-\u0020]/.test(rawUrl) &&
        !/%(?![0-9a-f]{2})/i.test(rawUrl)
      ) {
        const parsed = new URL(rawUrl);
        if (
          (parsed.protocol === "http:" || parsed.protocol === "https:") &&
          parsed.hostname &&
          !parsed.username &&
          !parsed.password
        ) {
          href = parsed.href;
        }
      }
    } catch {
      // Invalid URLs stay visible as ordinary, non-interactive text.
    }

    if (match.index > cursor) {
      pushPlainText(source.slice(cursor, match.index));
    }

    if (href) {
      parts.push({ text: rawUrl, href });
      if (rawUrl.length < raw.length) {
        pushPlainText(raw.slice(rawUrl.length));
      }
    } else {
      pushPlainText(raw);
    }

    cursor = match.index + raw.length;
  }

  if (cursor < source.length) {
    pushPlainText(source.slice(cursor));
  }

  return parts.length ? parts : [{ text: source }];
}
