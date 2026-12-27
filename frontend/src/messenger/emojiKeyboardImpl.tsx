import React from "react";
import { createMemoryAdapter, EmojiKeyboard } from "@softwhere-uz/react-native-emoji-keyboard";

type Props = Omit<React.ComponentProps<typeof EmojiKeyboard>, "storage">;

// Recently used emojis stay separate for each place that shows the keyboard.
const adapters = new Map<string, ReturnType<typeof createMemoryAdapter>>();

export default function EmojiKeyboardImpl({ storageKey, ...props }: Props & { storageKey: string }) {
  let storage = adapters.get(storageKey);
  if (!storage) adapters.set(storageKey, storage = createMemoryAdapter());
  return <EmojiKeyboard {...(props as React.ComponentProps<typeof EmojiKeyboard>)} storage={storage} />;
}
