import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Placeholders so modules that read config can load. Unit tests never
    // connect to these.
    env: {
      DATABASE_URL: "postgres://unused:unused@127.0.0.1:1/unused",
      JWT_SECRET: "test-secret-test-secret-test-secret-1234",
    },
  },
});
