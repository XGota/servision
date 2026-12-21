import { o } from "./i18n/owner.ts";

/**
 * The text for a failed owner call. The backend's error codes (`pin_in_use`, `invalid_priceE4`, ...) come in
 * `ApiError.message`; anything unknown falls back to the kind of failure.
 */
export function errorMessage(error: unknown): string {
  const { kind, message } = error as { kind?: string; message?: string };
  switch (message) {
    case "pin_in_use":
      return o.errors.pinInUse;
    case "invalid_pin":
      return o.errors.pinInvalid;
    case "staff_limit":
      return o.errors.staffLimit;
    case "staff_disabled":
      return o.errors.staffDisabled;
    case "cannot_modify_owner":
      return o.errors.cannotModifyOwner;
    case "section_exists":
      return o.errors.sectionExists;
    case "invalid_userId":
      return o.errors.invalidUser;
    case "invalid_tableIds":
      return o.errors.invalidTables;
    case "invalid_priceE4":
      return o.errors.priceInvalid;
    case "invalid_nameSq":
    case "invalid_nameEn":
    case "invalid_name":
      return o.errors.nameInvalid;
  }
  switch (kind) {
    case "network":
      return o.errors.network;
    case "forbidden":
      return o.errors.forbidden;
    case "not_found":
      return o.errors.notFound;
    case "bad_request":
      return o.errors.invalid;
    default:
      return o.errors.server;
  }
}
