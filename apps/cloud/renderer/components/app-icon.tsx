import { useState } from "react";
import { AppWindow } from '@phosphor-icons/react';
import type { SuiteAppId } from "@lumacast/suite";
import castIcon from "../assets/app-icons/cast.svg";
import cloudIcon from "../assets/app-icons/cloud.svg";
import fluxIcon from "../assets/app-icons/flux.svg";
import streamIcon from "../assets/app-icons/stream.svg";

const APP_ICONS: Partial<Record<SuiteAppId, string>> = {
  cast: castIcon,
  cloud: cloudIcon,
  flux: fluxIcon,
  stream: streamIcon,
};

/** A suite app's icon, or a neutral placeholder for apps without one yet. */
export function AppIcon({ app }: { app: SuiteAppId }) {
  const src = APP_ICONS[app];
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return <img src={src} alt="" className="size-6 shrink-0" onError={() => setFailed(true)} />;
  }

  return (
    <span
      aria-hidden="true"
      data-app-icon="placeholder"
      className="flex size-6 shrink-0 items-center justify-center rounded-control bg-tertiary text-secondary"
    >
      <AppWindow className="size-icon-md" />
    </span>
  );
}
