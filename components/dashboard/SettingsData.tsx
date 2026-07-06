import { getSettings } from "@/lib/settings";
import SettingsForm from "./SettingsForm";

/**
 * Server component — fetches current settings and passes to the client form.
 * Matches the AgentPanel / AgentData pattern.
 */
export default async function SettingsData() {
  const settings = getSettings();
  return <SettingsForm initialSettings={settings} />;
}
