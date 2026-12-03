export function contactDiffersFromPrefill(
  saved: { phone?: string | null } | null | undefined,
  submitted: { phone: string },
): boolean {
  return (saved?.phone ?? "").trim() !== submitted.phone.trim();
}
