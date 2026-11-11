import React from "react";
import Image from "next/image";

export const LandscapeSection: React.FC = () => {
  return (
    <div className="pointer-events-none absolute bottom-0 left-0 right-0 h-[640px] overflow-hidden z-0">
      {/* Top Gradient Fade Overlay - smooth seamless fade into #101110 */}
      <div className="absolute inset-0 z-10 bg-[linear-gradient(to_bottom,#101110_0%,rgba(16,17,16,0.92)_25%,rgba(16,17,16,0.35)_60%,rgba(16,17,16,0.05)_100%)]" />

      {/* Panorama Landscape Background Image */}
      <Image
        src="/image_20261007_225235.jpg"
        alt="Mountain landscape background"
        fill
        priority
        className="object-cover object-bottom opacity-[0.85]"
        sizes="100vw"
      />
    </div>
  );
};
