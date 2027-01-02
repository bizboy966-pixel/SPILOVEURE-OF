import { Redirect, useLocalSearchParams } from "expo-router";

export default function ChooseCountryRedirect() {
  const { ref, country } = useLocalSearchParams<{ ref?: string; country?: string }>();
  const query = new URLSearchParams({ via: "landing" });
  if (typeof ref === "string" && ref) query.set("ref", ref);
  if (typeof country === "string" && country) query.set("country", country);
  return <Redirect href={`/(auth)/register?${query.toString()}` as any} />;
}
