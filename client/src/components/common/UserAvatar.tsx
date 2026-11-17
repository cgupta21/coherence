"use client";

import React, { useState } from "react";
import Image from "next/image";
import { avatarSrc, DEFAULT_AVATAR } from "@/lib/avatars";

export function UserAvatar({ avatar, name, size = 32, className = "" }: {
  avatar?: string | null;
  name: string;
  size?: number;
  className?: string;
}) {
  const source = avatarSrc(avatar);
  const [failedSource, setFailedSource] = useState<string | null>(null);
  return <Image src={failedSource === source ? DEFAULT_AVATAR : source} alt={`${name || "Your"} avatar`}
    width={size} height={size} unoptimized onError={() => setFailedSource(source)}
    className={`shrink-0 rounded-full object-cover ${className}`} style={{ width: size, height: size }} />;
}
