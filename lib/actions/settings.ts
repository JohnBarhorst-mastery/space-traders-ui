"use server";

import { revalidatePath } from "next/cache";
import {
  getSettings,
  updateSettings,
  resetSettings,
} from "@/lib/settings";
import type { AutomationSettings, DeepPartial, PurchaseEntry } from "@/lib/settings";

/**
 * Read the current automation settings.
 * Called by SettingsPanel on initial load.
 */
export async function getSettingsAction(): Promise<AutomationSettings> {
  return getSettings();
}

/**
 * Save a full settings update. The `partial` argument is deep-merged onto
 * the current settings so callers only need to supply changed fields.
 *
 * Re-validates the dashboard so the settings tab reflects the new values.
 */
export async function updateSettingsAction(
  partial: DeepPartial<AutomationSettings>
): Promise<{ success: true; settings: AutomationSettings } | { success: false; error: string }> {
  try {
    const updated = updateSettings(partial);
    revalidatePath("/");
    return { success: true, settings: updated };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Unknown error updating settings",
    };
  }
}

/**
 * Reset all settings to factory defaults.
 */
export async function resetSettingsAction(): Promise<{
  success: true;
  settings: AutomationSettings;
} | { success: false; error: string }> {
  try {
    const defaults = resetSettings();
    revalidatePath("/");
    return { success: true, settings: defaults };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Unknown error resetting settings",
    };
  }
}

/**
 * Update just the purchase priority list.
 * Convenience action for the priority editor sub-form.
 */
export async function updatePurchasePriorityAction(
  priority: PurchaseEntry[]
): Promise<{ success: true; settings: AutomationSettings } | { success: false; error: string }> {
  return updateSettingsAction({ purchase: { priority } } satisfies DeepPartial<AutomationSettings>);
}
