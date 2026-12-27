import { deferred } from "@/src/components/deferred";

// The Chat is downloaded apart, and ahead of the tap from the dashboard.
export const MessengerScreen = deferred(() => import("@/src/messenger/MessengerScreen"));

export default function MessengerRoute() {
  return <MessengerScreen />;
}
