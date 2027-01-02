import { Redirect, useLocalSearchParams } from "expo-router";

export default function RegistrationEmailRedirect() {
  const { ref, country, email } = useLocalSearchParams<{ ref?: string; country?: string; email?: string }>();
  const query = new URLSearchParams({ via: "landing" });
  if (typeof ref === "string" && ref) query.set("ref", ref);
  if (typeof country === "string" && country) query.set("country", country);
  if (typeof email === "string" && email) query.set("email", email);
  return <Redirect href={`/(auth)/register?${query.toString()}` as any} />;
}
