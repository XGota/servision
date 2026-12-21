import { errorMessage } from "../errors.ts";
import { ops } from "../i18n/ops.ts";

/** The text for a failed admin call: the admin endpoints' own codes first, then the shared ones. */
export function opsErrorMessage(error: unknown): string {
  const { message } = error as { message?: string };
  switch (message) {
    case "staff_code_taken":
      return ops.newVenue.staffCodeTaken;
    case "invalid_staffCode":
      return ops.newVenue.staffCodeInvalid;
    case "user_disabled":
      return ops.newVenue.userDisabled;
    case "invalid_email":
      return ops.newVenue.emailInvalid;
    case "payload_too_large":
      return ops.errors.tooLarge;
    case "invalid_encoding":
      return ops.errors.encoding;
    case "menu_changed":
      return ops.errors.menuChanged;
  }
  return errorMessage(error);
}
