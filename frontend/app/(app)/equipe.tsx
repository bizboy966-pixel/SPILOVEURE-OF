import { Redirect } from "expo-router";

// The "Équipe" page was removed; old links land on the team details.
export default function EquipePage() {
  return <Redirect href="/(app)/team-details" />;
}
