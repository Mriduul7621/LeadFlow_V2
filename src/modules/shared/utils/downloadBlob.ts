/**
 * downloadBlob — the ONE browser blob-download mechanism (polish
 * batch; previously hand-rolled at five call sites).
 * ------------------------------------------------------------------
 * Creates an object URL for the blob, clicks a temporary
 * `a[download]` anchor, removes it, and revokes the URL after a
 * short delay. This is the exact pattern the installed Android
 * WebView smoke test verified (blob downloads work in the shell) —
 * the mechanism must not change; this helper only de-duplicates it.
 * The revoke is delayed (1s) at every site now: two sites revoked
 * immediately after click, which can race the download start in
 * some browsers; the delayed form is the majority pattern and is
 * behaviour-identical for the user.
 */
export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
