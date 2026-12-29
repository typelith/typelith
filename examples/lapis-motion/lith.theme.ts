// theme of examples/lapis-motion/app.tsx: keyframes and animations in the Tailwind theme structure (animate-rise / animate-wiggle / animate-drop).
export default {
  keyframes: {
    fadeUp: { from: { opacity: "0", translateY: "10px" }, "50%": { opacity: "0.25" }, to: { opacity: "1" } },
    rise: {
      from: { opacity: "0", transform: "translateY(20px) scale(0.5)" },
      to: { opacity: "1", transform: "translateY(0) scale(1)" },
    },
    wiggle: {
      "0%, 100%": { transform: "rotate(-3deg)" },
      "50%": { transform: "rotate(3deg)", animationTimingFunction: "linear" },
    },
    drop: {
      "0%": { translateY: "-100%" },
      "100%": { translateY: "0%" },
    },
  },
  animation: {
    rise: "rise 200ms linear",
    wiggle: "wiggle 1s ease-in-out infinite",
    drop: "drop 100ms linear 50ms 2 alternate both",
  },
};
