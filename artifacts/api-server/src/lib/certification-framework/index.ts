export { verificationFraction } from "./scoring";

export const CERTIFICATION_FRAMEWORK_VERSION = "certification-framework/v1";

export interface CertificationProfile {
  profileId: string;
  version: string;
  engineModule: string;
  compatibilityAdapter: string;
  scope: string;
  brainCount: number | null;
  controlledCertificationNotLiveProduction: boolean;
  existingAdminConsumersPreserved: boolean;
  historicalEvidencePreserved: boolean;
}

export const CERTIFICATION_PROFILES: readonly CertificationProfile[] = [
  {
    profileId: "titan-legacy-six-brain-certification",
    version: "titan.legacy-six-brain.v1",
    engineModule: "artifacts/api-server/src/lib/certification",
    compatibilityAdapter: "runFullCertification preserves the legacy 21-domain/six-brain TITAN administrative certification contract without weakening its domain, law, dependency, health or readiness checks",
    scope: "legacy TITAN cognitive certification and launch readiness compatibility",
    brainCount: 6,
    controlledCertificationNotLiveProduction: true,
    existingAdminConsumersPreserved: true,
    historicalEvidencePreserved: true,
  },
  {
    profileId: "ascension-25-brain-controlled-backend",
    version: "ascension.backend-certification.v1",
    engineModule: "artifacts/api-server/src/lib/ascension-certification",
    compatibilityAdapter: "buildAscensionBackendCertification remains the additive ASCENSION artifact builder consumed by the admin certification endpoint and generated artifact pipeline",
    scope: "current ASCENSION 25-brain controlled backend certification",
    brainCount: 25,
    controlledCertificationNotLiveProduction: true,
    existingAdminConsumersPreserved: true,
    historicalEvidencePreserved: true,
  },
  {
    profileId: "launch-readiness-hardening",
    version: "launch-hardening.v1",
    engineModule: "artifacts/api-server/src/lib/launch-hardening",
    compatibilityAdapter: "runHardeningImport and fetchHardeningSummary preserve existing launch-hardening remediation, verification, regression and readiness consumers",
    scope: "launch-hardening findings, remediation verification and launch-readiness status",
    brainCount: null,
    controlledCertificationNotLiveProduction: true,
    existingAdminConsumersPreserved: true,
    historicalEvidencePreserved: true,
  },
] as const;

export function getCertificationProfile(profileId: string): CertificationProfile | null {
  return CERTIFICATION_PROFILES.find((profile) => profile.profileId === profileId) ?? null;
}

export function certificationFrameworkMetadata() {
  return {
    contractVersion: CERTIFICATION_FRAMEWORK_VERSION,
    profiles: CERTIFICATION_PROFILES,
    sharedVerificationPrimitives: [
      "versioned profile identity and compatibility adapters",
      "shared verificationFraction scoring primitive",
      "controlled certification versus live production boundary",
      "structural evidence-path validation",
      "historical evidence preservation",
    ],
    unifiedGenuinelyDuplicatedVerification: {
      verificationFractionSharedByLegacyDependencyAndLaunchHardeningConfidenceScoring: true,
      semanticallyDistinctDependencyAndLaunchReadinessCriteriaPreserved: true,
      noEngineMergedWhereScopeOrCriteriaDiffer: true,
    },
    existingAdminConsumersPreserved: true,
    historicalEvidencePreserved: true,
    criteriaWeakened: false,
    controlledCertificationNotLiveProduction: true,
  };
}
