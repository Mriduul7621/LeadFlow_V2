import { apiRequest, ApiError, jsonBody } from './api/http';

/**
 * Unified profile photo upload (Mahadi, 2026-12-06).
 *
 * The picked image is downscaled to a ≤512px JPEG and uploaded to
 * the shared photo store (LH Storage `<employee_id>/avatar.jpg`)
 * via the LeadFlow backend (`POST /api/auth/profile-photo`), so the
 * same photo shows in Agent Hub, Learning Hub and LeadFlow. When
 * the store is not configured yet (503 `lh_storage_unconfigured`)
 * the caller keeps the data URL as a device-local avatar — the
 * previous behaviour — and tells the user plainly.
 */
export async function downscaleToJpegDataUrl(file: File, maxSide = 512): Promise<string | null> {
  return new Promise<string | null>(resolve => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(null);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      } catch {
        resolve(null);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(null);
    };
    img.src = objectUrl;
  });
}

export interface ProfilePhotoUploadResult {
  /** URL to store/show (LH public URL, or a local data URL). */
  avatarUrl: string;
  /** True when the photo landed in the shared LH store. */
  central: boolean;
}

export async function uploadProfilePhoto(file: File): Promise<ProfilePhotoUploadResult> {
  const dataUrl = await downscaleToJpegDataUrl(file);
  if (!dataUrl) {
    throw new Error('Could not read that image. Try a JPEG or PNG photo.');
  }
  try {
    const result = await apiRequest<{ avatarUrl: string }>('/api/auth/profile-photo', {
      method: 'POST',
      ...jsonBody({ imageBase64: dataUrl, contentType: 'image/jpeg' }),
    });
    // Cache-bust so every avatar shows the new photo immediately
    // instead of the previously cached object.
    return { avatarUrl: `${result.avatarUrl}?v=${Date.now()}`, central: true };
  } catch (err) {
    if (err instanceof ApiError && err.status === 503) {
      return { avatarUrl: dataUrl, central: false };
    }
    throw err;
  }
}

/** Remove the shared photo (best-effort) — callers clear local state. */
export async function removeProfilePhoto(): Promise<void> {
  try {
    await apiRequest('/api/auth/profile-photo', { method: 'DELETE' });
  } catch {
    // Best-effort: the local clear still applies.
  }
}
