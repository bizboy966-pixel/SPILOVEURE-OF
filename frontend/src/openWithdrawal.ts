import { Platform } from "react-native";

import { getUserSubdomainDestination, getUserSubdomainRedirectUrl, WITHDRAWAL_SUBDOMAIN_HOST } from "./siteSubdomainRouting";

type Navigator = { push: (href: any) => void; back: () => void; replace: (href: any) => void; canGoBack: () => boolean };

const web = () => Platform.OS === "web" && typeof window !== "undefined"
  && process.env.EXPO_PUBLIC_CAPACITOR_NATIVE !== "1";

/**
 * Go straight to the withdrawal address, without first opening a waiting screen
 * here: the page being left stays intact, so "back" returns to it at once.
 */
export function openWithdrawal(router: Navigator): void {
  const address = web()
    ? getUserSubdomainRedirectUrl(window.location.href, WITHDRAWAL_SUBDOMAIN_HOST, "/withdrawal")
    : null;
  if (address) window.location.assign(address);
  else router.push("/(app)/withdrawal");
}

/** Back from the withdrawal page, which has no screen before it on its address. */
export function leaveWithdrawal(router: Navigator): void {
  if (router.canGoBack()) router.back();
  else if (web() && getUserSubdomainDestination(window.location.hostname)) {
    if (/^https:\/\/(www\.)?spiloveure\.org\//.test(document.referrer) && window.history.length > 1) {
      window.history.back();
    } else {
      window.location.assign("https://spiloveure.org/dashboard");
    }
  } else router.replace("/(app)/dashboard");
}
