import { defineConfig } from "prisma/config";
import { loadEnv } from "./config/loadEnv";

loadEnv();

const dbUrl = process.env.DIRECT_URL || process.env.DATABASE_URL;
const requiresDatabase = process.argv.some((arg) =>
  ["migrate", "db", "studio"].includes(arg)
);
if (!dbUrl && requiresDatabase) {
  throw new Error(
    "DIRECT_URL or DATABASE_URL environment variable is required for Prisma database commands."
  );
}
const datasourceUrl =
  dbUrl || "postgresql://placeholder:placeholder@localhost:5432/placeholder";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: datasourceUrl,
  },
});
