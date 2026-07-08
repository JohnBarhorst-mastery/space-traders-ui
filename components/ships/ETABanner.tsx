"use client";

import { useRouter } from "next/navigation";
import ShipETACountdown from "@/components/ships/ShipETACountdown";

/**
 * Displays a live countdown until the ship arrives at its destination.
 * Calls router.refresh() when the arrival time is reached so the server
 * tree re-fetches the updated nav status.
 */
export default function ETABanner({
  arrival,
  destination,
  origin,
}: {
  arrival: string;
  destination: string;
  origin: string;
}) {
  const router = useRouter();
  return (
    <ShipETACountdown
      variant="banner"
      arrival={arrival}
      origin={origin}
      destination={destination}
      onComplete={() => router.refresh()}
    />
  );
}
