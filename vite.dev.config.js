import { defineConfig, mergeConfig } from "vite";
import config from "./vite.config.js";

const backend = {
  target: "http://[::1]:8080",
  changeOrigin: false,
  xfwd: false,
};

export default defineConfig(
  mergeConfig(config, {
    server: {
      host: "127.0.0.1",
      port: 8080,
      strictPort: true,
      proxy: {
        "^/api/v1(?:/|\\?|$)": backend,
        "^/actuator/health/liveness$": backend,
      },
    },
  }),
);
