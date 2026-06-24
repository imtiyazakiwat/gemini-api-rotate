/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        bg: "#0a0a0f",
        panel: "#13131a",
        panel2: "#1a1a24",
        border: "#262634",
        accent: "#6366f1",
        accent2: "#8b5cf6",
        ok: "#22c55e",
        warn: "#f59e0b",
        danger: "#ef4444",
        muted: "#71717a",
      },
    },
  },
  plugins: [],
};
