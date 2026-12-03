// Agent logins still need a valid email even when no contact email was
// supplied. Derive a deterministic alias from the mandatory phone number and
// the generated agent id, then apply the same workspace suffix as contact
// email aliases so every login stays tenant-scoped.
export function createPhoneAuthEmail(
  phone: string,
  agentId: string,
  workspaceId: string,
): string {
  const digits = String(phone ?? "").replace(/\D/g, "");

  if (digits.length !== 10) {
    throw new Error("A valid 10-digit phone number is required.");
  }

  if (!agentId) {
    throw new Error("An agent id is required.");
  }

  return createTenantAuthEmail(
    `agent${digits}${agentId.toLowerCase()}@agents.local`,
    workspaceId,
  );
}

export function createTenantAuthEmail(
  contactEmail: string,
  workspaceId: string,
): string {
  const [localPart, domain, extraPart] = contactEmail
    .trim()
    .toLowerCase()
    .split("@");

  if (!localPart || !domain || extraPart) {
    throw new Error("A valid contact email is required.");
  }

  const tenantTag = workspaceId.replace(/-/g, "");
  const suffix = `+${tenantTag}`;
  const tenantLocalPart = `${localPart.slice(0, 64 - suffix.length)}${suffix}`;
  const authEmail = `${tenantLocalPart}@${domain}`;

  if (authEmail.length > 254) {
    throw new Error(
      "This email address is too long to create a tenant-specific login alias.",
    );
  }

  return authEmail;
}
