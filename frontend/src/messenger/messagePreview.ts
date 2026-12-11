import type { ComponentProps } from "react";
import type { Ionicons } from "@expo/vector-icons";
import type { Attachment, Conversation, Message, OfflineAttachmentPreview, ReadReceipts } from "./types";

export type IoniconsName = ComponentProps<typeof Ionicons>["name"];

export type MessagePreview = {
  label: string;
  icon?: IoniconsName;
  isDraft?: boolean;
  sender?: string;
};

export type OutgoingReceiptStatus = "sent" | "delivered" | "read" | "pending";

export function getOutgoingReceiptStatus(
  message: Message | undefined,
  members: string[],
  userId: string,
  receipts: ReadReceipts = {},
): OutgoingReceiptStatus | null {
  if (!message || !userId || message.sender_id !== userId) return null;
  if (message.id.startsWith("pending:")) return "pending";

  const peers = members.filter(memberId => memberId !== userId);
  if (!peers.length) return "sent";

  const createdAt = Date.parse(message.created_at);
  const readBy = new Set(message.read_by || []);
  Object.entries(receipts).forEach(([memberId, readAt]) => {
    if (Number.isFinite(createdAt) && Date.parse(readAt) >= createdAt) readBy.add(memberId);
  });
  if (peers.every(memberId => readBy.has(memberId))) return "read";

  const deliveredBy = new Set([...(message.delivered_by || []), ...readBy]);
  if (peers.some(memberId => deliveredBy.has(memberId))) return "delivered";
  return "sent";
}

export function formatVoiceDuration(seconds?: number): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  const totalSeconds = Math.round(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  const remainder = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}:${remainder}`;
}

export function classifyAttachment(file: Attachment): OfflineAttachmentPreview {
  const mime = (file.mime || "").toLowerCase();
  const name = (file.name || "").toLowerCase();
  if (mime.startsWith("audio/")) {
    return {
      kind: "voice",
      ...(typeof file.duration_seconds === "number" && Number.isFinite(file.duration_seconds)
        ? { duration_seconds: file.duration_seconds }
        : {}),
      ...(file.view_once ? { view_once: true } : {}),
    };
  }
  if (file.sticker || name.startsWith("sticker-")) {
    return { kind: "sticker" };
  }
  if (mime.startsWith("image/")) {
    return {
      kind: "photo",
      ...(file.view_once ? { view_once: true } : {}),
    };
  }
  if (mime.startsWith("video/")) {
    return {
      kind: "video",
      ...(file.view_once ? { view_once: true } : {}),
    };
  }
  return { kind: "file" };
}

export function previewFromAttachmentSummary(summary: OfflineAttachmentPreview): MessagePreview {
  switch (summary.kind) {
    case "voice": {
      const duration = formatVoiceDuration(summary.duration_seconds);
      return {
        label: duration ? `Vocal ${duration}` : "Vocal",
        icon: "mic",
      };
    }
    case "photo":
      return {
        label: summary.view_once ? "Photo éphémère" : "Photo",
        icon: "camera-outline",
      };
    case "video":
      return {
        label: "Vidéo",
        icon: "videocam-outline",
      };
    case "sticker":
      return {
        label: "Sticker",
        icon: "happy-outline",
      };
    default:
      return {
        label: "Fichier",
        icon: "document-outline",
      };
  }
}

export function getMessagePreview(message?: Message): MessagePreview {
  if (!message) return { label: "" };
  if (message.deleted) return { label: "Message supprimé" };

  const text = (message.text || "").trim();
  const attachments = message.attachments || [];
  if (attachments.length > 0) {
    const voice = attachments.find(file => (file.mime || "").toLowerCase().startsWith("audio/"));
    if (voice) return previewFromAttachmentSummary(classifyAttachment(voice));

    const sticker = attachments.find(file => file.sticker || (file.name || "").toLowerCase().startsWith("sticker-"));
    if (sticker) {
      return text ? { label: text, icon: "happy-outline" } : previewFromAttachmentSummary(classifyAttachment(sticker));
    }

    const photo = attachments.find(file => (file.mime || "").toLowerCase().startsWith("image/"));
    if (photo) {
      return text ? { label: text, icon: "camera-outline" } : previewFromAttachmentSummary(classifyAttachment(photo));
    }

    const video = attachments.find(file => (file.mime || "").toLowerCase().startsWith("video/"));
    if (video) {
      return text ? { label: text, icon: "videocam-outline" } : previewFromAttachmentSummary(classifyAttachment(video));
    }

    const first = attachments[0];
    return {
      label: text || first.name || "Fichier",
      icon: "document-outline",
    };
  }

  if (text) return { label: text };

  if (message.offline_attachment_preview) {
    return previewFromAttachmentSummary(message.offline_attachment_preview);
  }

  if (message.offline_attachments) {
    return { label: "Média", icon: "document-outline" };
  }

  return { label: "" };
}

export function getConversationPreview(item: Conversation, userId?: string): MessagePreview {
  const draft = (item.draft || "").trim();
  if (item.last_message?.deleted) return { label: "Message supprimé" };
  if (draft && !item.last_message?.text) {
    return { label: draft, isDraft: true };
  }
  const lastPreview = getMessagePreview(item.last_message);
  if (lastPreview.label) {
    return item.last_message?.sender_id === userId ? { ...lastPreview, sender: "Vous" } : lastPreview;
  }
  if (draft) return { label: draft, isDraft: true };
  return { label: "" };
}
