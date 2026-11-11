import React from "react";

interface ToastProps {
  message: string | null;
}

export const Toast: React.FC<ToastProps> = ({ message }) => {
  if (!message) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-6 left-1/2 z-[100] -translate-x-1/2 rounded-full border border-[rgba(241,235,221,0.12)] bg-[#1B1C19] px-5 py-2.5 text-[13px] text-[#F1EBDD] shadow-2xl backdrop-blur-xl animate-[fadeIn_0.2s_ease]"
    >
      {message}
    </div>
  );
};
