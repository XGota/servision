/** What the generator created, for the local credentials files (tools/demo-data/out/, git-ignored). */

export interface VenueCredentials {
  /** The backend this venue lives on (the same name can exist on several). */
  api: string;
  name: string;
  venueId: string;
  staffCode: string;
  owner: {
    displayName: string;
    email: string;
    /** Null when the e-mail already belonged to a user (the backend then returns no password). */
    temporaryPassword: string | null;
  };
  manager: { displayName: string; pin: string } | null;
  waiters: { displayName: string; pin: string }[];
  /** Null when no owner session was available to ask for one. */
  pairingCode: { code: string; expiresAt: string } | null;
  tables: { name: string; area: string; seats: number; qrToken: string }[];
}

export interface CredentialsFile {
  generatedAt: string;
  api: string;
  seed: number;
  venues: VenueCredentials[];
}

/** Entries from before `api` was stored per venue belong to the file's `api`. */
export function venueApi(venue: VenueCredentials, file: CredentialsFile): string {
  return venue.api ?? file.api;
}

/** Merges a new run into the file of the earlier ones: a venue created again replaces its entry, the rest stay. */
export function mergeCredentials(previous: CredentialsFile | null, current: CredentialsFile): CredentialsFile {
  const byKey = new Map<string, VenueCredentials>();
  const add = (file: CredentialsFile) => {
    for (const venue of file.venues) {
      const api = venueApi(venue, file);
      byKey.set(`${api}\u0000${venue.name}`, { ...venue, api });
    }
  };
  if (previous) add(previous);
  add(current);
  return { ...current, venues: [...byKey.values()] };
}

export function renderCredentialsMarkdown(file: CredentialsFile): string {
  const lines: string[] = [
    "# Servision demo credentials (local dev only)",
    "",
    `Generated ${file.generatedAt} against ${file.api} with seed ${file.seed}. Do not commit or share.`,
    "",
  ];
  for (const v of file.venues) {
    lines.push(`## ${v.name}`, "");
    lines.push(`- Backend: ${v.api}`);
    lines.push(`- Staff code: \`${v.staffCode}\``);
    lines.push(`- Venue id: \`${v.venueId}\``);
    lines.push(
      `- Owner: ${v.owner.displayName}, \`${v.owner.email}\`, ` +
        (v.owner.temporaryPassword === null
          ? "no new password (the e-mail already belonged to a user)"
          : `temporary password \`${v.owner.temporaryPassword}\``),
    );
    if (v.pairingCode) lines.push(`- Station pairing code: \`${v.pairingCode.code}\` (valid until ${v.pairingCode.expiresAt})`);
    lines.push("", "| Role | Name | PIN |", "| --- | --- | --- |");
    if (v.manager) lines.push(`| manager | ${v.manager.displayName} | \`${v.manager.pin}\` |`);
    for (const w of v.waiters) lines.push(`| waiter | ${w.displayName} | \`${w.pin}\` |`);
    lines.push("", "| Table | Area | Seats | QR token |", "| --- | --- | --- | --- |");
    for (const t of v.tables) lines.push(`| ${t.name} | ${t.area} | ${t.seats} | \`${t.qrToken}\` |`);
    lines.push("");
  }
  return lines.join("\n");
}
