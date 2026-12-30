// Web-browser-only download entry for the Windows desktop client served by the
// LanTalk server itself (/api/v1/client-update). Hidden inside the desktop app.
import React, { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { desktop } from "./transport";

type WebClientOffer = {
  arch: "amd64" | "arm64";
  version: string;
  filename: string;
  size: number;
};

let cached: Promise<WebClientOffer | null> | undefined;

async function preferredArches(): Promise<("amd64" | "arm64")[]> {
  try {
    const uad = (
      navigator as Navigator & {
        userAgentData?: {
          getHighEntropyValues?: (
            hints: string[],
          ) => Promise<{ architecture?: string }>;
        };
      }
    ).userAgentData;
    const data = await uad?.getHighEntropyValues?.(["architecture"]);
    if (data?.architecture?.toLowerCase() === "arm") return ["arm64", "amd64"];
  } catch {}
  return ["amd64", "arm64"];
}

async function detectOffer(): Promise<WebClientOffer | null> {
  if (desktop) return null;
  for (const arch of await preferredArches()) {
    try {
      const res = await fetch("/api/v1/client-update?arch=" + arch, {
        credentials: "omit",
        cache: "no-store",
      });
      if (!res.ok) continue;
      const body = await res.json();
      if (
        body?.available &&
        typeof body.version === "string" &&
        typeof body.filename === "string" &&
        typeof body.size === "number" &&
        body.size > 0
      ) {
        return {
          arch,
          version: body.version,
          filename: body.filename,
          size: body.size,
        };
      }
    } catch {}
  }
  return null;
}

export function WebClientDownload({
  variant,
}: {
  variant: "corner" | "sidebar";
}) {
  const [offer, setOffer] = useState<WebClientOffer | null>(null);
  useEffect(() => {
    if (desktop) return;
    let active = true;
    cached ??= detectOffer();
    void cached.then((found) => {
      if (active) setOffer(found);
    });
    return () => {
      active = false;
    };
  }, []);
  if (desktop || !offer) return null;
  const mb = (offer.size / (1024 * 1024)).toFixed(1);
  const href = "/api/v1/client-update/binary?arch=" + offer.arch;
  const title = `${offer.filename} (${mb} MB)`;
  return (
    <a
      className={variant === "corner" ? "webDownloadCorner" : "webDownloadSide"}
      href={href}
      download={offer.filename}
      title={title}
      aria-label={"PC 앱 다운로드 (" + offer.filename + ")"}
    >
      <Download aria-hidden="true" />
      <span>PC 앱 다운로드</span>
      {variant === "corner" && <small>v{offer.version}</small>}
    </a>
  );
}
