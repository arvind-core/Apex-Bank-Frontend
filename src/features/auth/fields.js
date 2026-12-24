export const details = {
  loginId: ["User ID", "username"],
  password: ["Password", "current-password", "password"],
  currentPassword: ["Current password", "current-password", "password"],
  newPassword: ["New password", "new-password", "password"],
  confirmation: ["Confirm new password", "new-password", "password"],
  fullName: ["Full name", "name"],
  nickname: ["Nickname (optional)", "nickname"],
  dateOfBirth: ["Date of birth", "bday", "date"],
  email: ["Email address", "email", "email"],
  phoneNumber: ["Mobile number", "tel-national", "tel", "numeric"],
  line1: ["Address line 1", "address-line1"],
  line2: ["Address line 2 (optional)", "address-line2"],
  city: ["City", "address-level2"],
  state: ["State or region", "address-level1"],
  postalCode: ["Postal code", "postal-code"],
  country: ["Country code", "country"],
  code: ["Verification code", "one-time-code", "text", "numeric"],
  invitationReference: ["Invitation reference", "off"],
  invitationSecret: ["Invitation secret", "off", "password"],
};

export function fieldLabel(name) {
  return details[name][0];
}
