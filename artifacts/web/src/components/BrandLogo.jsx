import React, { useEffect, useState } from 'react';

// The Hostinger-hosted copy of the logo proved unavailable from the Replit and
// validation environments. This packaged asset preserves the original Starks
// brand mark without depending on that third-party CDN for first-party chrome.
export const DEFAULT_BRAND_LOGO = "/images/starks-logo.png";
const LOCAL_BRAND_FALLBACK = "/images/starks-logo-fallback.png";

export default function BrandLogo({ src = DEFAULT_BRAND_LOGO, fallbackSrc = LOCAL_BRAND_FALLBACK, alt = "Starks Global Group", onError, ...props }) {
  const [failedSrc, setFailedSrc] = useState(null);

  useEffect(() => {
    setFailedSrc(null);
  }, [src]);

  const handleError = (event) => {
    setFailedSrc(src);
    onError?.(event);
  };

  return (
    <img
      src={failedSrc === src ? fallbackSrc : src}
      alt={alt}
      onError={handleError}
      {...props}
    />
  );
}
