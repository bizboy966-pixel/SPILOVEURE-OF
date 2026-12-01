export type AnnouncementMessagePart =
  | { type: "text"; value: string }
  | { type: "link"; value: string };

const HTTP_URL_PATTERN = /https?:\/\/[^\s<>"']+/gi;

function trimUrlPunctuation(value: string): string {
  let end = value.length;

  while (end > 0 && /[.,!?;:]/.test(value[end - 1])) {
    end -= 1;
  }

  const closingPairs: Record<string, string> = {
    ")": "(",
    "]": "[",
    "}": "{",
  };
  while (end > 0) {
    const closing = value[end - 1];
    const opening = closingPairs[closing];
    if (!opening) break;
    const segment = value.slice(0, end);
    const openingCount = segment.split(opening).length - 1;
    const closingCount = segment.split(closing).length - 1;
    if (closingCount <= openingCount) break;
    end -= 1;
  }

  return value.slice(0, end);
}

export function splitAnnouncementMessage(
  message: string,
): AnnouncementMessagePart[] {
  const parts: AnnouncementMessagePart[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  HTTP_URL_PATTERN.lastIndex = 0;

  while ((match = HTTP_URL_PATTERN.exec(message)) !== null) {
    const url = trimUrlPunctuation(match[0]);
    if (!url) continue;

    if (match.index > lastIndex) {
      parts.push({ type: "text", value: message.slice(lastIndex, match.index) });
    }
    parts.push({ type: "link", value: url });
    lastIndex = match.index + url.length;
    HTTP_URL_PATTERN.lastIndex = lastIndex;
  }

  if (lastIndex < message.length) {
    parts.push({ type: "text", value: message.slice(lastIndex) });
  }

  return parts;
}
