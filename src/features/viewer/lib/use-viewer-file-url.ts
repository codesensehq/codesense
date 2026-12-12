// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";

import { useFrameRecord } from "@/features/dashboard/components/use-frame-record";
import { buildViewerUrl } from "@/shared/lib/viewer-file-type";
import { getHttpApiPort } from "@/tauri/commands";

import { useFileVersion } from "./file-versions";

export type ViewerFileUrl =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; url: string };

/**
 * The address the app's local server gives a file of the team's content (or any file it may read),
 * once the file's frame is minted, as `ImageViewer` gets one: PDF and Word bytes are served, not
 * read through the text commands. `error` when the server is off or the frame can't be minted.
 * A write the viewer did not make (`bumpFileVersion`) gives a new address, so the bytes reload.
 */
export function useViewerFileUrl(filePath: string, teamContentPath: string): ViewerFileUrl {
  // `undefined` while the port resolves, `null` when the server is off.
  const [port, setPort] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    getHttpApiPort()
      .then((p) => !cancelled && setPort(p))
      .catch(() => !cancelled && setPort(null));
    return () => {
      cancelled = true;
    };
  }, []);
  const version = useFileVersion(filePath);
  const { frameRecord, frameError } = useFrameRecord(port, {
    documentPath: filePath,
    contentRoot: teamContentPath,
    slot: "document",
  });
  if (port === null || frameError) return { status: "error" };
  if (port === undefined || !frameRecord || frameRecord.grant.dashboard !== filePath)
    return { status: "loading" };
  return {
    status: "ready",
    url: buildViewerUrl(port, teamContentPath, filePath, {
      v: version,
      origin: frameRecord.origin,
    }),
  };
}
