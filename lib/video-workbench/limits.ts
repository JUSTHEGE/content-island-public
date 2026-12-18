// Shared by the upload UI, API validation and media worker.
export const MAX_UPLOAD = 2 * 1024 ** 3;
export const CHUNK_BYTES = 8 * 1024 ** 2;
export const MAX_DURATION = 2 * 60 * 60;
export const MAX_LIBRARY_BYTES = 20 * 1024 ** 3;
export const VIDEO_LIMITS = {
  fileMB: MAX_UPLOAD / 1024 ** 2,
  minutes: MAX_DURATION / 60,
  libraryGB: MAX_LIBRARY_BYTES / 1024 ** 3,
};

export function mediaProcessingTimeout(duration: number) {
  return Math.max(15 * 60_000, Math.ceil(duration * 1000));
}
