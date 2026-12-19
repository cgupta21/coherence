"use client";
import { useEffect } from "react";
import { warmServer } from "@/lib/readiness";

export function AuthConnection() {
  useEffect(() => { void warmServer(); }, []);
  return null;
}
