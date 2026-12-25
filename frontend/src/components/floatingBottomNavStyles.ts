import { Platform } from "react-native";
import { theme } from "../theme";

const FLOATING_NAV_ESTIMATED_HEIGHT = 88;
export const FLOATING_NAV_CONTENT_GAP = 12;
export const FLOATING_NAV_WEB_CONTENT_GAP = 40;
export const FLOATING_NAV_WEB_VISUAL_BOTTOM_INSET = 12;

export function floatingBottomNavBottomInset(safeAreaBottom: number): number {
  return Platform.OS === "web" ? 34 : Math.max(0, safeAreaBottom);
}

export function floatingBottomNavVisualBottomInset(safeAreaBottom: number): number {
  return Platform.OS === "web"
    ? FLOATING_NAV_WEB_VISUAL_BOTTOM_INSET
    : Math.max(0, safeAreaBottom);
}

export function floatingBottomNavContentGap(): number {
  return Platform.OS === "web" ? FLOATING_NAV_WEB_CONTENT_GAP : FLOATING_NAV_CONTENT_GAP;
}

export function floatingBottomNavContentPadding(safeAreaBottom: number): number {
  return FLOATING_NAV_ESTIMATED_HEIGHT +
    floatingBottomNavBottomInset(safeAreaBottom) +
    floatingBottomNavContentGap();
}

export const floatingBottomNavStyles = {
  bar: {
    flexDirection: "row" as const,
    alignItems: "flex-end" as const,
    justifyContent: "space-around" as const,
    width: "100%" as const,
    maxWidth: 680,
    alignSelf: "center" as const,
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radius.xl,
    paddingHorizontal: 8,
    paddingTop: 8,
    paddingBottom: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
    shadowColor: "#0B2D6F",
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.1,
    shadowRadius: 18,
    elevation: 8,
  },
  item: {
    flex: 1,
    alignItems: "center" as const,
    gap: 2,
    paddingVertical: 4,
  },
  centerSlot: {
    alignItems: "center" as const,
    marginTop: -34,
    marginHorizontal: 4,
    width: 64,
  },
  centerButton: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: theme.colors.primary,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    borderWidth: 5,
    borderColor: theme.colors.surface,
    shadowColor: "#1B5BFF",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.35,
    shadowRadius: 14,
    elevation: 14,
  },
  centerLabel: {
    fontSize: 10,
    fontWeight: "900" as const,
    color: theme.colors.primary,
    marginTop: 4,
  },
};
