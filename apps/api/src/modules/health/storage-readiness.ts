import { access, constants as fsConstants } from 'fs/promises';
import { resolve, sep } from 'path';

export interface StorageReadiness {
  ok: boolean;
  reason?: string;
}

/**
 * Is the document store usable? Checks the root is readable and writable, and (when a marker file
 * name is configured) that the marker exists. The marker is how we tell a real network mount from
 * the empty directory a bind mount leaves behind when the share is not mounted.
 */
export async function checkStorageReadiness(
  rootPath: string,
  markerFile?: string,
): Promise<StorageReadiness> {
  const root = resolve(rootPath);
  try {
    await access(root, fsConstants.R_OK | fsConstants.W_OK);
  } catch {
    return { ok: false, reason: 'storage root not readable/writable' };
  }

  const marker = (markerFile ?? '').trim();
  if (marker) {
    const full = resolve(root, marker);
    if (!full.startsWith(root + sep)) {
      return { ok: false, reason: 'invalid storage marker path' };
    }
    try {
      await access(full, fsConstants.R_OK);
    } catch {
      return { ok: false, reason: 'storage marker file missing (share not mounted?)' };
    }
  }
  return { ok: true };
}
