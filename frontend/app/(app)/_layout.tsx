import { Stack, useGlobalSearchParams, usePathname, useRouter, useSegments } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Platform, View } from "react-native";
import { useAuth } from "@/src/auth";
import { useI18n } from "@/src/i18n";
import { CommunityPopup } from "@/src/components/CommunityPopup";
import { SupportGroupPopup } from "@/src/components/SupportGroupPopup";
import { prefetchScreens } from "@/src/prefetchScreens";
import { LoginAnnouncementPopup } from "@/src/components/LoginAnnouncementPopup";
import { PwaLoginInstallPrompt } from "@/src/components/PwaLoginInstallPrompt";
import { NotificationToaster } from "@/src/components/NotificationToaster";
import { PushBootstrap } from "@/src/components/PushBootstrap";
import TelegramFab from "@/src/components/TelegramFab";
import { ActivationProvider } from "@/src/components/ActivationGuard";
import { NavigationTransitionProvider } from "@/src/messenger/NavigationTransition";
import { api } from "@/src/api";
import { BottomNavClearanceProvider } from "@/src/components/BottomNavClearance";
import { chatOpensInPlace } from "@/src/messenger/chatOrigin";
import { buildRoute, getUserSubdomainDestination, getUserSubdomainHostForRoute, WITHDRAWAL_SUBDOMAIN_HOST, getUserSubdomainRedirectUrl } from "@/src/siteSubdomainRouting";

/**
 * v27c (2026-02-14) — activation flow rétabli.
 *
 * L'utilisateur non activé arrive sur le dashboard gratuit. L'activation
 * reste accessible depuis son bouton dédié, tandis que les opérations et
 * services payants restent protégés. Les routes ouvertes aux comptes pending :
 *   - /pay, /pay-ashtec (sélecteur + gateway direct)
 *   - /activation, /activation-ashtec, /activation-crypto-auto
 *   - /dashboard (accueil gratuit)
 *   - /transactions (historique)
 *   - /tasks + /tasks-more + /task-earnings (tâches accessibles avant activation)
 *   - /ads (participation sans récompense avant activation)
 *   - /advertising + /ad-create + /special-task-create (campagnes ouvertes
 *     jusqu'au paiement; leur diffusion reste soumise au paiement et à la validation)
 *   - /purchase-payment uniquement pour les campagnes (ads/special_task)
 *   - /campaign-history (historique des campagnes lancées)
 *   - /profile (permet à l'utilisateur de vérifier/modifier ses infos)
 * Toute autre route protégée bounce automatiquement vers `/(app)/pay`.
 *
 * Une fois `max_level >= 1`, le guard laisse passer (activation-required
 * modal on-demand pour les actions protégées si le compte redevient
 * pending, ce qui n'arrive pas en pratique).
 */
const PENDING_ALLOWED_SEGMENTS = new Set<string>([
  "pay", "pay-ashtec",
  "activation", "activation-ashtec", "activation-crypto-auto",
  "dashboard", "transactions", "advertising", "ads", "tasks", "tasks-more", "task-earnings", "marketplace", "community",
  "ad-create", "special-task-create", "campaign-history", "purchase-payment",
  "profile",
  // Deposits and sends are open before activation; the server enforces limits.
  "depot", "envoyer", "echanger",
]);

/** Download the site's program from another of our addresses, once. */
function prefetchAddress(currentUrl: string, targetHost: string) {
  if ((navigator as any).connection?.saveData) return;
  const home = getUserSubdomainRedirectUrl(currentUrl, targetHost, "/");
  if (!home) return;
  // The program is split in several files: take every one already loaded here.
  const sources = [
    ...Array.from(document.querySelectorAll<HTMLScriptElement>("script[src]"), (script) => script.src),
    ...performance.getEntriesByType("resource").map((entry) => entry.name),
  ];
  for (const address of sources) {
    const source = new URL(address, currentUrl);
    if (source.origin !== window.location.origin || !/^\/_expo\/.*\.js$/.test(source.pathname)) continue;
    const href = new URL(source.pathname, home).href;
    if (document.head.querySelector(`link[href="${href}"]`)) continue;
    const link = document.createElement("link");
    link.rel = "prefetch";
    link.href = href;
    document.head.appendChild(link);
  }
}

export default function AppLayout() {
  const { user, loading } = useAuth();
  const { lang, setLang, ready: languageReady, hasLocalPreference } = useI18n();
  const router = useRouter();
  const segments = useSegments() as string[];
  const route = buildRoute(usePathname(), useGlobalSearchParams());
  const [communityDone, setCommunityDone] = useState(false);
  const [loginNoticesDone, setAnnouncementsDone] = useState(false);
  const [payChatStatus, setPayChatStatus] = useState<"idle" | "checking" | "done">("idle");

  const isPending = useMemo(() => {
    if (!user || user.role === "admin") return false;
    return user.status === "pending" && (user.max_level || 0) === 0;
  }, [user]);

  // v27e (2026-02-14) — le bouton flottant Telegram et le pop-up chaîne
  // d'information ne doivent apparaître QUE pour les comptes réellement
  // activés (paiement confirmé). Un compte "pending" (inscrit mais non
  // activé) ne doit pas y avoir accès.
  const isActivated = useMemo(() => {
    if (!user) return false;
    return user.status === "active" && (user.max_level || 0) >= 1;
  }, [user]);
  const canShowCommunityPopup = isActivated || isPending;
  const needsAccountAccess = !!user && user.role !== "admin" && user.auth_flow_version === 2 && isActivated &&
    !user.main_password_created;

  // v27d (2026-02-14) — compute the "bounce" decision at render time so
  // we can short-circuit `<Stack>` BEFORE the target screen has a chance
  // to render + flash. Previously the target route mounted, its `load()`
  // spinner rendered, and only then the `useEffect` fired `router.replace`
  // → the user saw the target page appear then instantly disappear.
  // Expo can retain this layout while a root-level identity route opens.
  // An off-screen payment guard must not redirect that route back to /pay.
  const inAppGroup = segments[0] === "(app)";
  const currentSeg = inAppGroup ? (segments[1] || "") : "";
  const globalParams = useGlobalSearchParams<{ kind?: string }>();
  const pendingCampaignCheckoutAllowed = currentSeg !== "purchase-payment" ||
    ["ads", "special_task"].includes(String(globalParams.kind || ""));
  const isMessenger = currentSeg === "messenger";
  const isDashboard = inAppGroup && currentSeg === "dashboard";
  const subdomainTargetHost = Platform.OS === "web" && typeof window !== "undefined"
    && !(isMessenger && chatOpensInPlace())
    ? getUserSubdomainHostForRoute(segments)
    : null;
  const subdomainRedirectUrl = subdomainTargetHost && typeof window !== "undefined"
    ? getUserSubdomainRedirectUrl(window.location.href, subdomainTargetHost, route)
    : null;

  // chat.* and retrait.* are reached by an action, and load the site again:
  // nothing may come in front of what was asked, so no pop-up is opened there.
  const quietAddress = Platform.OS === "web" && typeof window !== "undefined"
    && process.env.EXPO_PUBLIC_CAPACITOR_NATIVE !== "1"
    && !!getUserSubdomainDestination(window.location.hostname);
  const announcementsDone = loginNoticesDone || quietAddress;

  useEffect(() => {
    if (!subdomainRedirectUrl || typeof window === "undefined") return;
    window.location.replace(subdomainRedirectUrl);
  }, [subdomainRedirectUrl]);

  // Reset only when the authenticated identity changes. Refreshing user data
  // or moving between screens must not reopen the announcement queue.
  useEffect(() => {
    setAnnouncementsDone(false);
    setCommunityDone(false);
  }, [user?.id]);

  useEffect(() => {
    if (loading || user || currentSeg !== "pay") {
      if (user || currentSeg !== "pay") setPayChatStatus("idle");
      return;
    }
    let active = true;
    setPayChatStatus("checking");
    api.get<{ user: { id: string } }>("/identity/chat/session", { auth: false, credentials: "include" })
      .then(() => { if (active) router.replace("/account-access?source=chat" as any); })
      .catch(() => { if (active) router.replace("/(auth)/login" as any); })
      .finally(() => { if (active) setPayChatStatus("done"); });
    return () => { active = false; };
  }, [loading, user, currentSeg, router]);
  const shouldBounceToPay = inAppGroup &&
    !loading && !!user && isPending && !isMessenger &&
    (!PENDING_ALLOWED_SEGMENTS.has(currentSeg) || !pendingCampaignCheckoutAllowed);

  // Once the dashboard is up, fetch the files of the pages opened most, then
  // make them available to retrait.*, another address of the same site.
  useEffect(() => {
    if (!user?.id || !isActivated || !isDashboard || user.role === "admin") return;
    if (Platform.OS !== "web" || process.env.EXPO_PUBLIC_CAPACITOR_NATIVE === "1") return;
    let active = true;
    const timer = setTimeout(() => {
      void prefetchScreens().then(() => {
        if (active) prefetchAddress(window.location.href, WITHDRAWAL_SUBDOMAIN_HOST);
      });
    }, 1200);
    return () => { active = false; clearTimeout(timer); };
  }, [user?.id, user?.role, isActivated, isDashboard]);

  // Load the most visited pages ahead of the first tap.
  useEffect(() => {
    if (!user?.id || !isActivated || user.role === "admin") return;
    const timer = setTimeout(() => {
      for (const path of [
        "/wallet", "/withdrawals/mine?refresh_provider=false", "/team/levels", "/transactions",
      ]) api.get(path).catch(() => {});
    }, 1500);
    return () => clearTimeout(timer);
  }, [user?.id, user?.role, isActivated]);

  useEffect(() => {
    if (!languageReady || loading || hasLocalPreference) return;
    const pref = user?.preferred_language;
    if ((pref === "fr" || pref === "en") && pref !== lang) {
      setLang(pref).catch(() => {});
    }
  }, [languageReady, loading, hasLocalPreference, user?.id, user?.preferred_language, lang, setLang]);

  useEffect(() => {
    if (loading || !inAppGroup) return;
    if (!user && currentSeg === "pay") return;
    if (!user && !isMessenger) {
      router.replace("/(auth)/login");
      return;
    }
    if (needsAccountAccess && !isMessenger) {
      router.replace("/account-access" as any);
      return;
    }
    if (shouldBounceToPay) {
      router.replace("/(app)/pay");
    }
  }, [user, loading, shouldBounceToPay, router, isMessenger, needsAccountAccess, currentSeg, inAppGroup]);

  // While we're about to bounce, render an empty screen so the target
  // page never has a chance to mount + call its API + spin. This kills
  // the "click, enter, exit" flash the user reported.
  if (subdomainRedirectUrl) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#F6F8FB" }}>
        <ActivityIndicator size="large" color="#1769e8" />
      </View>
    );
  }
  if (shouldBounceToPay || (inAppGroup && needsAccountAccess && !isMessenger)) {
    return <View style={{ flex: 1, backgroundColor: "#fff" }} />;
  }
  if (!loading && !user && currentSeg === "pay" && payChatStatus !== "done") {
    return <View style={{ flex: 1, backgroundColor: "#F6F8FB", alignItems: "center", justifyContent: "center" }} />;
  }

  return (
    <ActivationProvider>
      <View style={{ flex: 1 }}>
        <BottomNavClearanceProvider>
          <NavigationTransitionProvider>
            <>
              <Stack screenOptions={{ headerShown: false }} />
              {user && inAppGroup && (
                <>
                  {!quietAddress && (
                    <LoginAnnouncementPopup
                      key={user.id}
                      userId={user.id}
                      onDone={() => setAnnouncementsDone(true)}
                      suppressed={currentSeg === "withdrawal"}
                    />
                  )}
                  {!quietAddress && !isMessenger && currentSeg !== "withdrawal" && announcementsDone && (
                    <PwaLoginInstallPrompt />
                  )}
                  {!quietAddress && !isMessenger && currentSeg !== "withdrawal" && canShowCommunityPopup && announcementsDone && <CommunityPopup userId={user.id} onDone={() => setCommunityDone(true)} />}
                  {!quietAddress && !isMessenger && currentSeg !== "withdrawal" && isActivated && announcementsDone && <SupportGroupPopup enabled={communityDone} />}
                  {!isMessenger && announcementsDone && <NotificationToaster />}
                  {!isMessenger && announcementsDone && <PushBootstrap />}
                  {isDashboard && isActivated && <TelegramFab />}
                </>
              )}
            </>
          </NavigationTransitionProvider>
        </BottomNavClearanceProvider>
      </View>
    </ActivationProvider>
  );
}
