export class ComputeProviderError extends Error {
  constructor(message: string, readonly code: string, readonly providerId = "unknown") {
    super(message);
    this.name = "ComputeProviderError";
  }
}

export class ComputeProviderActivationError extends ComputeProviderError {
  constructor(providerId: string, detail: string) {
    super(`Compute provider ${providerId} is not activated for live execution: ${detail}`, "provider_activation_required", providerId);
    this.name = "ComputeProviderActivationError";
  }
}

export class ComputeProviderUnsupportedError extends ComputeProviderError {
  constructor(providerId: string, operation: string, detail?: string) {
    super(`Compute provider ${providerId} does not support verified ${operation}${detail ? `: ${detail}` : ""}`, "provider_operation_unsupported", providerId);
    this.name = "ComputeProviderUnsupportedError";
  }
}

export class ComputeProviderValidationError extends ComputeProviderError {
  constructor(providerId: string, detail: string) {
    super(`Invalid compute provider request for ${providerId}: ${detail}`, "provider_request_invalid", providerId);
    this.name = "ComputeProviderValidationError";
  }
}

export function sanitizeComputeProviderError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/\b(e2b_[A-Za-z0-9_\-]{8,})\b/g, "e2b_[redacted]")
    .replace(/\b(bearer\s+)[A-Za-z0-9._~+-]+/gi, "$1[redacted]")
    .replace(/((?:api[_-]?key|access[_-]?token|token|password|secret)\s*[=:]\s*)[^&\s,;]+/gi, "$1[redacted]")
    .slice(0, 500);
}
