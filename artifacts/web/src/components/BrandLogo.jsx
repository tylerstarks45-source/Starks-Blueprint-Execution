import React, { useEffect, useState } from 'react';

// The Hostinger-hosted copy of the logo proved unavailable from the Replit and
// validation environments. Use the platform's packaged brand icon as the default
// so first-party navigation never depends on that third-party CDN.
export const DEFAULT_BRAND_LOGO = "/icons/icon-192.png";
const LOCAL_BRAND_FALLBACK = "/icons/icon-192.png";

export default function BrandLogo({ src = DEFAULT_BRAND_LOGO, fallbackSrc = LOCAL_BRAND_FALLBACK, alt = "Starks Global Group", ...props }) {
  const [failedSrc, setFailedSrc] = useState(null);

  useEffect(() => {
    setFailedSrc(null);
  }, [src]);

  return (
    <img
      src={failedSrc === src ? fallbackSrc : src}
      alt={alt}
      onError={() => setFailedSrc(src)}
      {...props}
    />
  );
}
