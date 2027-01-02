import { Redirect, useLocalSearchParams } from "expo-router";

export default function WelcomeRedirect() {
  const { ref } = useLocalSearchParams<{ ref?: string }>();
  const query = new URLSearchParams({ via: "landing" });
  if (typeof ref === "string" && ref) query.set("ref", ref);
  return <Redirect href={`/(auth)/register?${query.toString()}` as any} />;
}
