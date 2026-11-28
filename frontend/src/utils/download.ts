/**
 * Robust browser download helpers.
 *
 * The old pattern `a.click(); URL.revokeObjectURL(url)` is broken on
 * Firefox/Safari (and flaky on some Chrome versions): the anchor is never
 * attached to the DOM, and the object URL is revoked synchronously right
 * after click() — before the browser has a chance to start the download,
 * so the download is silently dropped. These helpers attach the anchor,
 * click it, remove it, and defer revocation.
 */

export function triggerDownload(url: string, filename?: string): void {
  const a = document.createElement('a');
  a.href = url;
  if (filename) a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  triggerDownload(url, filename);
  // Revoke after the download has had a chance to start.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
