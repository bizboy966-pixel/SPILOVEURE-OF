import React from "react";
import { GestureResponderEvent, Linking, Platform, StyleSheet, Text, TextStyle } from "react-native";
import { theme } from "../theme";
import { splitHttpLinks } from "../utils/httpLinks";

type Props = {
  children: string;
  style?: TextStyle | TextStyle[];
  linkStyle?: TextStyle;
  numberOfLines?: number;
  testID?: string;
};

function openSafeUrl(href: string) {
  if (Platform.OS === "web" && typeof window !== "undefined") {
    window.open(href, "_blank", "noopener,noreferrer");
    return;
  }
  void Linking.openURL(href).catch(() => {});
}

export function HttpLinkifiedText({
  children, style, linkStyle, numberOfLines, testID,
}: Props) {
  const parts = splitHttpLinks(typeof children === "string" ? children : String(children ?? ""));
  let linkIndex = 0;

  return (
    <Text style={style} numberOfLines={numberOfLines} testID={testID}>
      {parts.map((part, index) => {
        if (!part.href) return part.text;
        const currentLinkIndex = linkIndex++;
        return (
          <Text
            key={`http-link-${index}`}
            accessibilityRole="link"
            onPress={(event: GestureResponderEvent) => {
              event.stopPropagation();
              openSafeUrl(part.href!);
            }}
            style={[styles.link, linkStyle]}
            testID={testID ? `${testID}-url-${currentLinkIndex}` : undefined}
          >
            {part.text}
          </Text>
        );
      })}
    </Text>
  );
}

const styles = StyleSheet.create({
  link: {
    color: theme.colors.primary,
    fontWeight: "700",
    textDecorationLine: "underline",
  },
});
