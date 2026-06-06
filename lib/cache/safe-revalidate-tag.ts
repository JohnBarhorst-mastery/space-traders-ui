import "server-only";

import { revalidateTag } from "next/cache";

let warnedMissingStore = false;

/**
 * Best-effort tag revalidation that is safe to call from daemon/automation
 * contexts where Next's static generation store may be unavailable.
 */
export function safeRevalidateTag(tag: string): void {
  try {
    revalidateTag(tag, "max");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const missingStore =
      message.includes("static generation store missing") ||
      message.includes("can only be called inside");

    if (!missingStore) throw error;

    if (!warnedMissingStore) {
      console.warn(
        "[cache] revalidateTag unavailable in this runtime context; cache tag updates will be skipped"
      );
      warnedMissingStore = true;
    }
  }
}
