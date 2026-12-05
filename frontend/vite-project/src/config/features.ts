import { useAuth } from "@clerk/clerk-react";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { apiRequest } from "../lib/api";

export const ENABLE_PAYWALL = false;
export const SHOW_PRO_BADGES = false;

export const FEATURES = {
  adjustments: { tier: "free", label: "Color and tone" },
  crop: { tier: "free", label: "Crop and transform" },
  filmLooks: { tier: "free", label: "Film looks" },
  curves: { tier: "pro", label: "Tone curves" },
  hsl: { tier: "pro", label: "HSL mixer" },
  cube: { tier: "pro", label: "3D LUT import" },
  perspective: { tier: "pro", label: "Perspective correction" },
  effects: { tier: "pro", label: "Retouch and studio frames" },
  layers: { tier: "pro", label: "Typography and watermarks" },
  presets: { tier: "pro", label: "Custom recipes" },
  batch: { tier: "pro", label: "Batch export" },
  export: { tier: "free", label: "Image export" },
  export4k: { tier: "pro", label: "4K export" },
  videoTrim: { tier: "free", label: "Video trim and split" },
  videoFraming: { tier: "free", label: "Video framing" },
  videoAudio: { tier: "free", label: "Video audio tools" },
  videoConvert: { tier: "free", label: "Video conversion and compression" },
  videoLooks: { tier: "pro", label: "Video film looks" },
  videoOverlays: { tier: "pro", label: "Video overlays" },
  videoCaptions: { tier: "pro", label: "Video captions" },
  videoExport1080: { tier: "pro", label: "1080p local video export" },
} as const;

export type FeatureKey = keyof typeof FEATURES;

export function useStudioEntitlements() {
  const { getToken, isSignedIn, userId } = useAuth();
  const { data } = useQuery({
    queryKey: ["image-studio-entitlements", userId],
    enabled: ENABLE_PAYWALL && Boolean(isSignedIn),
    queryFn: async () =>
      (await apiRequest("/billing/summary", getToken)).json() as Promise<{
        paid: boolean;
      }>,
    retry: false,
    staleTime: 30_000,
  });
  return useCallback(
    (key: FeatureKey) => ({
      allowed:
        !ENABLE_PAYWALL || FEATURES[key].tier === "free" || data?.paid === true,
      badge: SHOW_PRO_BADGES && FEATURES[key].tier === "pro",
    }),
    [data?.paid],
  );
}

export function useFeatureAccess(key: FeatureKey) {
  return useStudioEntitlements()(key);
}
