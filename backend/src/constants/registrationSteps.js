const REGISTRATION_STEPS = {
  ACCOUNT_CREDENTIALS: 1,
  PERSONAL_INFORMATION: 2,
  CONTACT_INFORMATION: 3,
  ADDRESS_INFORMATION: 4,
  EMERGENCY_CONTACT: 5,
  HEALTHCARE_PREFERENCES: 6,
};

const REGISTRATION_SECTION_BY_STEP = {
  1: "accountCredentials",
  2: "personalInformation",
  3: "contactInformation",
  4: "addressInformation",
  5: "emergencyContact",
  6: "healthcarePreferences",
};

const ALL_REGISTRATION_SECTIONS = [
  "accountCredentials",
  "personalInformation",
  "contactInformation",
  "addressInformation",
  "emergencyContact",
  "healthcarePreferences",
  "biologicalInformation",
  "consentInformation",
];

module.exports = { REGISTRATION_STEPS, REGISTRATION_SECTION_BY_STEP, ALL_REGISTRATION_SECTIONS };
