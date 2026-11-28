import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const api = process.env.API_URL ?? "http://localhost:4310";

export default defineConfig({
  plugins: [react()],
  server: { port: Number(process.env.WEB_PORT ?? 5310), proxy: { "/api": api } },
  preview: { port: Number(process.env.WEB_PORT ?? 5310), proxy: { "/api": api } },
});
