import { safeRevalidateTag } from "@/lib/cache/safe-revalidate-tag";

export function updateTag(tag: string): void {
  safeRevalidateTag(tag);
}
